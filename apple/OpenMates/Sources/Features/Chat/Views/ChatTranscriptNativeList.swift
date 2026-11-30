// Specification: specifications/features/chats/specification.yml
// Assertions: chats.layout.responsive-history, chats.surface.semantic-parity
// Specification: specifications/features/chat-navigation/specification.yml
// Assertions: chat-navigation.open.local-first-coherent
// Native chat transcript list. The transcript rows stay the existing SwiftUI
// views; a UICollectionView (iOS) or NSCollectionView (macOS) hosts them so
// only the rows on screen are
// laid out, measured and kept in the accessibility tree. Opening a long chat
// no longer measures the whole 50-message window up front, and scrolling
// reuses cells instead of keeping every realized text view alive.
//
// ─── Web source ─────────────────────────────────────────────────────
// Svelte:  frontend/packages/ui/src/components/ChatHistory.svelte
// CSS:     frontend/packages/ui/src/styles/chat.css
//          .chat-history-content (max-width 1000px, centered; row gap and
//          padding come from the same tokens as the SwiftUI transcript)
// Tokens:  SpacingTokens.generated.swift
// ────────────────────────────────────────────────────────────────────

import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Scroll commands for the transcript, whichever scroll view backs it.
/// Ids are row ids (message ids, fixed row ids) plus the edges
/// `ChatTranscriptScrollProxy.top` and `ChatTranscriptScrollProxy.bottom`.
@MainActor
struct ChatTranscriptScrollProxy {
    static let top = "scroll-top"
    static let bottom = "scroll-bottom"

    private let perform: @MainActor (String, UnitPoint?) -> Void

    init(perform: @escaping @MainActor (String, UnitPoint?) -> Void) {
        self.perform = perform
    }

    func scrollTo(_ id: String, anchor: UnitPoint? = nil) {
        perform(id, anchor)
    }
}

/// The transcript's rows in display order: full-width chrome (banner, call
/// strip) first, then the centered history rows.
struct ChatTranscriptListSections: Equatable {
    var chrome: [String]
    var rows: [String]
}

/// What the transcript reports back to ChatView; identical on every platform.
struct ChatTranscriptListCallbacks {
    /// Content offset from the top (insets included) and whether the end is reached.
    var geometry: @MainActor (_ contentOffsetY: CGFloat, _ isAtBottom: Bool) -> Void = { _, _ in }
    var visibleRowsChanged: @MainActor (Set<String>) -> Void = { _ in }
    var userScroll: @MainActor () -> Void = {}
    /// Vertical drag translation while the user's finger is down (macOS: a
    /// wheel or trackpad push against an already reached edge).
    var drag: @MainActor (_ translationY: CGFloat) -> Void = { _ in }
    var tap: @MainActor () -> Void = {}
    /// A layout pass showed the newest row; carries the number of rows.
    var newestRowVisible: @MainActor (_ rowCount: Int) -> Void = { _ in }
}

/// Diffable snapshots require unique ids; a duplicate row is shown once.
private func uniqueTranscriptIDs(_ ids: [String], excluding excluded: Set<String> = []) -> [String] {
    var seen = excluded
    return ids.filter { seen.insert($0).inserted }
}

#if os(iOS)

/// Hosts the transcript rows in a UICollectionView. `row` builds the SwiftUI
/// view of one row id; it is re-evaluated for on-screen rows on every update.
struct ChatTranscriptNativeList: UIViewRepresentable {
    let sections: ChatTranscriptListSections
    let controller: ChatTranscriptListController
    let row: @MainActor (String) -> AnyView
    let callbacks: ChatTranscriptListController.Callbacks

    func makeUIView(context: Context) -> UICollectionView {
        controller.makeCollectionView()
    }

    func updateUIView(_ view: UICollectionView, context: Context) {
        controller.update(sections: sections, environment: context.environment, row: row, callbacks: callbacks)
    }

    static func dismantleUIView(_ view: UICollectionView, coordinator: ()) {
        view.delegate = nil
    }
}

/// Owns the collection view, its data source and the scroll commands.
/// Kept in ChatView state so the scroll proxy can reach it.
@MainActor
final class ChatTranscriptListController: NSObject, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    typealias Callbacks = ChatTranscriptListCallbacks

    private enum Section: Int { case chrome, rows }
    /// The first layout of a row uses this height before SwiftUI measures it.
    private static let estimatedRowHeight: CGFloat = 160

    private(set) weak var collectionView: UICollectionView?
    private var dataSource: UICollectionViewDiffableDataSource<Int, String>?
    private var sections = ChatTranscriptListSections(chrome: [], rows: [])
    private var hasSnapshot = false
    private var row: @MainActor (String) -> AnyView = { _ in AnyView(EmptyView()) }
    private var environment = EnvironmentValues()
    private var callbacks = Callbacks()
    private var generation = 0
    private var cellGenerations: [ObjectIdentifier: Int] = [:]
    private var visibleRows: Set<String> = []
    private var lastGeometry: (CGFloat, Bool)?
    private var pendingScroll: (id: String, anchor: UnitPoint?)?
    private var needsVisibleRefresh = false

    func makeCollectionView() -> UICollectionView {
        let layout = UICollectionViewCompositionalLayout { index, _ in Self.layoutSection(index) }
        let view = ChatTranscriptCollectionView(frame: .zero, collectionViewLayout: layout)
        view.onWillLayout = { [weak self] in self?.willLayout() }
        view.onLayout = { [weak self] in self?.didLayout() }
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.accessibilityIdentifier = "chat-history-container"
        view.delegate = self

        let registration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
            self?.configure(cell, id: id)
        }
        dataSource = UICollectionViewDiffableDataSource<Int, String>(collectionView: view) { view, indexPath, id in
            view.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
        }

        // Keyboard dismissal observes transcript taps without consuming taps
        // on embeds, links or buttons inside the rows.
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        view.addGestureRecognizer(tap)

        collectionView = view
        return view
    }

    func update(sections: ChatTranscriptListSections, environment: EnvironmentValues,
                row: @escaping @MainActor (String) -> AnyView, callbacks: Callbacks) {
        self.row = row
        self.environment = environment
        self.callbacks = callbacks
        generation &+= 1
        guard let collectionView, let dataSource else { return }

        if !hasSnapshot || sections != self.sections {
            self.sections = sections
            hasSnapshot = true
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([Section.chrome.rawValue, Section.rows.rawValue])
            snapshot.appendItems(uniqueTranscriptIDs(sections.chrome), toSection: Section.chrome.rawValue)
            snapshot.appendItems(uniqueTranscriptIDs(sections.rows, excluding: Set(sections.chrome)),
                                 toSection: Section.rows.rawValue)
            dataSource.apply(snapshot, animatingDifferences: false)
        }

        // On-screen rows show the new state in the next layout pass of this
        // frame; several state updates in one frame cost one row refresh.
        needsVisibleRefresh = true
        collectionView.setNeedsLayout()
    }

    /// Runs before each layout pass: rebuilds the on-screen rows from the
    /// latest state once; rows off screen catch up when they appear.
    fileprivate func willLayout() {
        guard needsVisibleRefresh, let collectionView, let dataSource else { return }
        needsVisibleRefresh = false
        for indexPath in collectionView.indexPathsForVisibleItems {
            guard let cell = collectionView.cellForItem(at: indexPath),
                  cellGenerations[ObjectIdentifier(cell)] != generation,
                  let id = dataSource.itemIdentifier(for: indexPath) else { continue }
            configure(cell, id: id)
        }
    }

    // MARK: Scrolling

    func scrollTo(_ id: String, anchor: UnitPoint?) {
        guard let collectionView, hasSnapshot, collectionView.bounds.height > 0 else {
            pendingScroll = (id, anchor)
            return
        }
        pendingScroll = nil
        // Rows below or above the viewport may still carry estimated heights;
        // each pass sizes the rows around the target, so repeat until stable.
        willLayout()
        for _ in 0..<4 {
            collectionView.layoutIfNeeded()
            guard let target = targetOffset(for: id, anchor: anchor, in: collectionView) else { return }
            if abs(collectionView.contentOffset.y - target) < 0.5 { break }
            collectionView.setContentOffset(CGPoint(x: collectionView.contentOffset.x, y: target), animated: false)
        }
        reportGeometry()
    }

    private func targetOffset(for id: String, anchor: UnitPoint?, in view: UICollectionView) -> CGFloat? {
        let insets = view.adjustedContentInset
        let minimum = -insets.top
        let maximum = max(minimum, view.contentSize.height + insets.bottom - view.bounds.height)
        let target: CGFloat
        switch id {
        case ChatTranscriptScrollProxy.top:
            target = minimum
        case ChatTranscriptScrollProxy.bottom:
            target = maximum
        default:
            guard let indexPath = dataSource?.indexPath(for: id),
                  let frame = view.layoutAttributesForItem(at: indexPath)?.frame else { return nil }
            let viewport = view.bounds.height - insets.top - insets.bottom
            if let anchor {
                // ScrollViewProxy semantics: the anchor point of the row meets
                // the same anchor point of the visible area.
                target = frame.minY + frame.height * anchor.y - viewport * anchor.y - insets.top
            } else {
                // No anchor: scroll the least distance that shows the row.
                let visibleTop = view.contentOffset.y + insets.top
                if frame.minY < visibleTop {
                    target = frame.minY - insets.top
                } else if frame.maxY > visibleTop + viewport {
                    target = frame.maxY - viewport - insets.top
                } else {
                    target = view.contentOffset.y
                }
            }
        }
        return min(max(target, minimum), maximum)
    }

    // MARK: Delegate

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell,
                        forItemAt indexPath: IndexPath) {
        guard cellGenerations[ObjectIdentifier(cell)] != generation,
              let id = dataSource?.itemIdentifier(for: indexPath) else { return }
        configure(cell, id: id)
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
        false
    }

    func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool {
        false
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        callbacks.userScroll()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.isTracking {
            callbacks.drag(scrollView.panGestureRecognizer.translation(in: scrollView).y)
        }
        reportGeometry()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }

    @objc private func handleTap() {
        callbacks.tap()
    }

    // MARK: Private

    private func didLayout() {
        if let pendingScroll {
            scrollTo(pendingScroll.id, anchor: pendingScroll.anchor)
        } else {
            reportGeometry()
        }
    }

    private func configure(_ cell: UICollectionViewCell, id: String) {
        let content = row(id)
        let environment = environment
        // The row id is the SwiftUI identity: a reused cell never carries one
        // row's view state (expanded blocks, selections) into another row.
        cell.contentConfiguration = UIHostingConfiguration {
            content.environment(\.self, environment).id(id)
        }
        .margins(.all, 0)
        cell.backgroundConfiguration = .clear()
        cellGenerations[ObjectIdentifier(cell)] = generation
    }

    private func reportGeometry() {
        guard let view = collectionView, view.bounds.height > 0 else { return }
        let insets = view.adjustedContentInset
        let offset = max(0, view.contentOffset.y + insets.top)
        let isAtBottom = view.contentSize.height + insets.bottom - view.contentOffset.y <= view.bounds.height + 8
        if lastGeometry.map({ $0.0 != offset || $0.1 != isAtBottom }) ?? true {
            lastGeometry = (offset, isAtBottom)
            callbacks.geometry(offset, isAtBottom)
        }

        let visibleBounds = view.bounds
        var rows: Set<String> = []
        for indexPath in view.indexPathsForVisibleItems where indexPath.section == Section.rows.rawValue {
            guard let frame = view.layoutAttributesForItem(at: indexPath)?.frame,
                  frame.height > 0, frame.intersects(visibleBounds),
                  let id = dataSource?.itemIdentifier(for: indexPath) else { continue }
            rows.insert(id)
        }
        if rows != visibleRows {
            visibleRows = rows
            callbacks.visibleRowsChanged(rows)
        }
        if let newest = sections.rows.last, rows.contains(newest) {
            callbacks.newestRowVisible(sections.rows.count)
        }
    }

    private static func layoutSection(_ index: Int) -> NSCollectionLayoutSection {
        let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1),
                                          heightDimension: .estimated(estimatedRowHeight))
        let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)])
        let section = NSCollectionLayoutSection(group: group)
        if index == Section.rows.rawValue {
            // `.chat-history-content` vertical padding; the row gap lives in the
            // rows themselves so rows that render nothing add no gap.
            section.contentInsets = NSDirectionalEdgeInsets(top: .spacing4, leading: 0, bottom: .spacing4, trailing: 0)
        }
        return section
    }
}

/// Reports every layout pass so pending scroll commands run once the rows
/// have real bounds and content size changes update the edge state.
private final class ChatTranscriptCollectionView: UICollectionView {
    var onWillLayout: (@MainActor () -> Void)?
    var onLayout: (@MainActor () -> Void)?

    /// Accessibility sees the rows on screen in reading order, like a
    /// virtualized web list. UIKit's default exposure builds cells for
    /// off-screen rows, which realizes the whole transcript on every
    /// accessibility or UI-automation query and stalls the main thread.
    override var accessibilityElements: [Any]? {
        get { visibleCells.sorted { $0.frame.minY < $1.frame.minY } }
        set { }
    }

    override func accessibilityElementCount() -> Int {
        visibleCells.count
    }

    override func accessibilityElement(at index: Int) -> Any? {
        let cells = visibleCells.sorted { $0.frame.minY < $1.frame.minY }
        return cells.indices.contains(index) ? cells[index] : nil
    }

    override func index(ofAccessibilityElement element: Any) -> Int {
        let cells = visibleCells.sorted { $0.frame.minY < $1.frame.minY }
        return cells.firstIndex { $0 === element as AnyObject } ?? NSNotFound
    }

    override func layoutSubviews() {
        onWillLayout?()
        super.layoutSubviews()
        onLayout?()
    }
}

#elseif os(macOS)

/// Hosts the transcript rows in an NSCollectionView inside an NSScrollView.
/// `row` builds the SwiftUI view of one row id; it is re-evaluated for
/// on-screen rows on every update.
struct ChatTranscriptNativeList: NSViewRepresentable {
    let sections: ChatTranscriptListSections
    let controller: ChatTranscriptListController
    let row: @MainActor (String) -> AnyView
    let callbacks: ChatTranscriptListController.Callbacks

    func makeNSView(context: Context) -> NSScrollView {
        controller.makeScrollView()
    }

    func updateNSView(_ view: NSScrollView, context: Context) {
        controller.update(sections: sections, environment: context.environment, row: row, callbacks: callbacks)
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: ()) {
        (view.documentView as? NSCollectionView)?.delegate = nil
    }
}

/// Owns the scroll view, collection view, data source and the scroll commands.
/// Kept in ChatView state so the scroll proxy can reach it. Mirrors the iOS
/// controller: same sections, same row refresh, same scroll semantics.
@MainActor
final class ChatTranscriptListController: NSObject, NSCollectionViewDelegate, NSGestureRecognizerDelegate {
    typealias Callbacks = ChatTranscriptListCallbacks

    private enum Section: Int { case chrome, rows }
    /// The first layout of a row uses this height before SwiftUI measures it.
    private static let estimatedRowHeight: CGFloat = 160

    private(set) weak var scrollView: NSScrollView?
    private weak var collectionView: NSCollectionView?
    private var dataSource: NSCollectionViewDiffableDataSource<Int, String>?
    private var sections = ChatTranscriptListSections(chrome: [], rows: [])
    private var hasSnapshot = false
    private var row: @MainActor (String) -> AnyView = { _ in AnyView(EmptyView()) }
    private var environment = EnvironmentValues()
    private var callbacks = Callbacks()
    private var generation = 0
    private var rowWidth: CGFloat = 0
    private var visibleRows: Set<String> = []
    private var lastGeometry: (CGFloat, Bool)?
    private var pendingScroll: (id: String, anchor: UnitPoint?)?
    private var needsVisibleRefresh = false
    private var isScrollingProgrammatically = false

    func makeScrollView() -> NSScrollView {
        let layout = NSCollectionViewCompositionalLayout { index, _ in Self.layoutSection(index) }
        let collection = ChatTranscriptCollectionView(frame: .zero)
        collection.collectionViewLayout = layout
        collection.onWillLayout = { [weak self] in self?.willLayout() }
        collection.onLayout = { [weak self] in self?.didLayout() }
        collection.isSelectable = false
        collection.allowsEmptySelection = true
        collection.backgroundColors = [.clear]
        collection.delegate = self
        collection.register(ChatTranscriptRowItem.self, forItemWithIdentifier: ChatTranscriptRowItem.identifier)

        dataSource = NSCollectionViewDiffableDataSource<Int, String>(collectionView: collection) { [weak self] view, indexPath, id in
            let item = view.makeItem(withIdentifier: ChatTranscriptRowItem.identifier, for: indexPath)
            if let item = item as? ChatTranscriptRowItem { self?.configure(item, id: id) }
            return item
        }

        let scroll = ChatTranscriptScrollView(frame: .zero)
        scroll.documentView = collection
        scroll.drawsBackground = false
        scroll.contentView.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = false
        scroll.autohidesScrollers = true
        scroll.automaticallyAdjustsContentInsets = false
        scroll.contentInsets = NSEdgeInsetsZero
        scroll.scrollerStyle = .overlay
        scroll.setAccessibilityIdentifier("chat-history-container")
        scroll.onWheel = { [weak self] event in self?.handleWheel(event) }

        scroll.contentView.postsBoundsChangedNotifications = true
        collection.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(didScroll),
                                               name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        NotificationCenter.default.addObserver(self, selector: #selector(didScroll),
                                               name: NSView.frameDidChangeNotification, object: collection)
        NotificationCenter.default.addObserver(self, selector: #selector(willStartLiveScroll),
                                               name: NSScrollView.willStartLiveScrollNotification, object: scroll)

        // Keyboard dismissal observes transcript clicks without consuming
        // clicks on embeds, links or buttons inside the rows.
        let click = NSClickGestureRecognizer(target: self, action: #selector(handleTap))
        click.delaysPrimaryMouseButtonEvents = false
        click.delegate = self
        collection.addGestureRecognizer(click)

        scrollView = scroll
        collectionView = collection
        return scroll
    }

    func update(sections: ChatTranscriptListSections, environment: EnvironmentValues,
                row: @escaping @MainActor (String) -> AnyView, callbacks: Callbacks) {
        self.row = row
        self.environment = environment
        self.callbacks = callbacks
        generation &+= 1
        guard let collectionView, let dataSource else { return }

        if !hasSnapshot || sections != self.sections {
            self.sections = sections
            hasSnapshot = true
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([Section.chrome.rawValue, Section.rows.rawValue])
            snapshot.appendItems(uniqueTranscriptIDs(sections.chrome), toSection: Section.chrome.rawValue)
            snapshot.appendItems(uniqueTranscriptIDs(sections.rows, excluding: Set(sections.chrome)),
                                 toSection: Section.rows.rawValue)
            dataSource.apply(snapshot, animatingDifferences: false)
        }

        // On-screen rows show the new state in the next layout pass of this
        // frame; several state updates in one frame cost one row refresh.
        needsVisibleRefresh = true
        collectionView.needsLayout = true
    }

    /// Runs before each layout pass: rebuilds the on-screen rows from the
    /// latest state once; rows off screen catch up when they appear.
    fileprivate func willLayout() {
        guard let collectionView, let dataSource else { return }
        let width = collectionView.bounds.width
        if width != rowWidth {
            rowWidth = width
            generation &+= 1
            needsVisibleRefresh = true
        }
        guard needsVisibleRefresh else { return }
        needsVisibleRefresh = false
        for item in collectionView.visibleItems() {
            guard let item = item as? ChatTranscriptRowItem, item.generation != generation,
                  let indexPath = collectionView.indexPath(for: item),
                  let id = dataSource.itemIdentifier(for: indexPath) else { continue }
            configure(item, id: id)
        }
    }

    // MARK: Scrolling

    func scrollTo(_ id: String, anchor: UnitPoint?) {
        guard let scrollView, let collectionView, hasSnapshot, scrollView.contentView.bounds.height > 0 else {
            pendingScroll = (id, anchor)
            return
        }
        pendingScroll = nil
        // Rows below or above the viewport may still carry estimated heights;
        // each pass sizes the rows around the target, so repeat until stable.
        willLayout()
        isScrollingProgrammatically = true
        defer { isScrollingProgrammatically = false }
        let clip = scrollView.contentView
        for _ in 0..<4 {
            collectionView.layoutSubtreeIfNeeded()
            guard let target = targetOffset(for: id, anchor: anchor, in: collectionView, clip: clip) else { break }
            if abs(clip.bounds.origin.y - target) < 0.5 { break }
            clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: target))
            scrollView.reflectScrolledClipView(clip)
        }
        reportGeometry()
    }

    private func contentHeight(of view: NSCollectionView) -> CGFloat {
        view.collectionViewLayout?.collectionViewContentSize.height ?? view.frame.height
    }

    private func targetOffset(for id: String, anchor: UnitPoint?, in view: NSCollectionView,
                              clip: NSClipView) -> CGFloat? {
        let viewport = clip.bounds.height
        let maximum = max(0, contentHeight(of: view) - viewport)
        let target: CGFloat
        switch id {
        case ChatTranscriptScrollProxy.top:
            target = 0
        case ChatTranscriptScrollProxy.bottom:
            target = maximum
        default:
            guard let indexPath = dataSource?.indexPath(for: id),
                  let frame = view.layoutAttributesForItem(at: indexPath)?.frame else { return nil }
            if let anchor {
                // ScrollViewProxy semantics: the anchor point of the row meets
                // the same anchor point of the visible area.
                target = frame.minY + frame.height * anchor.y - viewport * anchor.y
            } else {
                // No anchor: scroll the least distance that shows the row.
                let visibleTop = clip.bounds.origin.y
                if frame.minY < visibleTop {
                    target = frame.minY
                } else if frame.maxY > visibleTop + viewport {
                    target = frame.maxY - viewport
                } else {
                    target = visibleTop
                }
            }
        }
        return min(max(target, 0), maximum)
    }

    // MARK: Events

    @objc private func didScroll() {
        guard !isScrollingProgrammatically else { return }
        reportGeometry()
    }

    @objc private func willStartLiveScroll() {
        callbacks.userScroll()
    }

    @objc private func handleTap() {
        callbacks.tap()
    }

    /// Wheel and trackpad pushes against an edge that is already reached do
    /// not move the content, so they page the history through `drag`.
    private func handleWheel(_ event: NSEvent) {
        guard event.momentumPhase.isEmpty, event.scrollingDeltaY != 0,
              let scrollView, let collectionView else { return }
        callbacks.userScroll()
        let clip = scrollView.contentView
        let atTop = clip.bounds.origin.y <= 0.5
        let atBottom = clip.bounds.maxY >= contentHeight(of: collectionView) - 0.5
        if event.scrollingDeltaY > 0, atTop {
            callbacks.drag(8)
        } else if event.scrollingDeltaY < 0, atBottom {
            callbacks.drag(-8)
        }
    }

    nonisolated func gestureRecognizer(_ gestureRecognizer: NSGestureRecognizer,
                                       shouldRecognizeSimultaneouslyWith other: NSGestureRecognizer) -> Bool {
        true
    }

    // MARK: Private

    private func didLayout() {
        if let pendingScroll {
            scrollTo(pendingScroll.id, anchor: pendingScroll.anchor)
        } else {
            reportGeometry()
        }
    }

    private func configure(_ item: ChatTranscriptRowItem, id: String) {
        // The row id is the SwiftUI identity: a reused item never carries one
        // row's view state (expanded blocks, selections) into another row.
        let content = row(id)
        let environment = environment
        item.setContent(AnyView(content.environment(\.self, environment).id(id)), width: rowWidth)
        item.generation = generation
    }

    private func reportGeometry() {
        guard let scrollView, let view = collectionView, scrollView.contentView.bounds.height > 0 else { return }
        let clip = scrollView.contentView
        let offset = max(0, clip.bounds.origin.y)
        let isAtBottom = contentHeight(of: view) - clip.bounds.origin.y <= clip.bounds.height + 8
        if lastGeometry.map({ $0.0 != offset || $0.1 != isAtBottom }) ?? true {
            lastGeometry = (offset, isAtBottom)
            callbacks.geometry(offset, isAtBottom)
        }

        let visibleBounds = clip.bounds
        var rows: Set<String> = []
        for item in view.visibleItems() {
            guard let indexPath = view.indexPath(for: item), indexPath.section == Section.rows.rawValue,
                  let frame = view.layoutAttributesForItem(at: indexPath)?.frame,
                  frame.height > 0, frame.intersects(visibleBounds),
                  let id = dataSource?.itemIdentifier(for: indexPath) else { continue }
            rows.insert(id)
        }
        if rows != visibleRows {
            visibleRows = rows
            callbacks.visibleRowsChanged(rows)
        }
        if let newest = sections.rows.last, rows.contains(newest) {
            callbacks.newestRowVisible(sections.rows.count)
        }
    }

    private static func layoutSection(_ index: Int) -> NSCollectionLayoutSection {
        let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1),
                                          heightDimension: .estimated(estimatedRowHeight))
        let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)])
        let section = NSCollectionLayoutSection(group: group)
        if index == Section.rows.rawValue {
            // `.chat-history-content` vertical padding; the row gap lives in the
            // rows themselves so rows that render nothing add no gap.
            section.contentInsets = NSDirectionalEdgeInsets(top: .spacing4, leading: 0, bottom: .spacing4, trailing: 0)
        }
        return section
    }
}

/// One transcript row: a hosting view pinned to the item, sized from the
/// SwiftUI content at the list's width.
private final class ChatTranscriptRowItem: NSCollectionViewItem {
    static let identifier = NSUserInterfaceItemIdentifier("ChatTranscriptRow")

    var generation = -1
    private var hosting: NSHostingView<AnyView>?
    private var content = AnyView(EmptyView())
    private var width: CGFloat = 0

    override func loadView() {
        let container = NSView(frame: .zero)
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor.clear.cgColor
        view = container
    }

    func setContent(_ content: AnyView, width: CGFloat) {
        self.content = content
        self.width = width
        apply()
    }

    private func apply() {
        let root = AnyView(content.frame(width: width > 0 ? width : nil, alignment: .topLeading))
        if let hosting {
            hosting.rootView = root
        } else {
            let hosting = NSHostingView(rootView: root)
            hosting.sizingOptions = []
            hosting.safeAreaRegions = []
            hosting.frame = view.bounds
            hosting.autoresizingMask = [.width, .height]
            view.addSubview(hosting)
            self.hosting = hosting
        }
    }

    /// Self-sizing: the row's height is the SwiftUI content's ideal height at
    /// the width the layout assigns.
    override func preferredLayoutAttributesFitting(
        _ layoutAttributes: NSCollectionViewLayoutAttributes
    ) -> NSCollectionViewLayoutAttributes {
        guard let attributes = layoutAttributes.copy() as? NSCollectionViewLayoutAttributes,
              let hosting else { return layoutAttributes }
        if abs(attributes.size.width - width) > 0.5 {
            width = attributes.size.width
            apply()
        }
        attributes.size = NSSize(width: attributes.size.width, height: ceil(hosting.fittingSize.height))
        return attributes
    }
}

/// Reports every layout pass so pending scroll commands run once the rows
/// have real bounds, and exposes only the on-screen rows to accessibility.
private final class ChatTranscriptCollectionView: NSCollectionView {
    var onWillLayout: (@MainActor () -> Void)?
    var onLayout: (@MainActor () -> Void)?

    override func layout() {
        MainActor.assumeIsolated { onWillLayout?() }
        super.layout()
        MainActor.assumeIsolated { onLayout?() }
    }

    /// Accessibility sees the rows on screen in reading order, like a
    /// virtualized web list, instead of realizing the whole transcript.
    override func accessibilityChildren() -> [Any]? {
        visibleItems().map(\.view).sorted { $0.frame.minY < $1.frame.minY }
    }
}

/// Forwards wheel events so pushes against a reached edge can page history.
private final class ChatTranscriptScrollView: NSScrollView {
    var onWheel: (@MainActor (NSEvent) -> Void)?

    override func scrollWheel(with event: NSEvent) {
        MainActor.assumeIsolated { onWheel?(event) }
        super.scrollWheel(with: event)
    }
}

#endif
