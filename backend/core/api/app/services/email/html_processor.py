import re
import logging

logger = logging.getLogger(__name__)

def process_brand_name(content: str, dark_mode: bool = False) -> str:
    """
    Replace all occurrences of "OpenMates" with a link containing appropriately styled "Open" and "Mates" parts.
    Uses special styling for occurrences within footer sections.
    
    Args:
        content: HTML content
        dark_mode: Whether dark mode is enabled
        
    Returns:
        Processed HTML content
    """
    # IMPORTANT: Do not inject raw HTML into MJML or rendered HTML head tags
    # (e.g. <mj-title>/<title>). Those tags expect plain text and must not
    # receive anchors/spans from brand-name styling.
    head_pattern = re.compile(r'(<(?:mj-head|head)\b[^>]*>.*?</(?:mj-head|head)>)', flags=re.DOTALL | re.IGNORECASE)
    head_match = head_pattern.search(content)
    if head_match:
        before_head = content[:head_match.start(1)]
        mj_head = head_match.group(1)
        after_head = content[head_match.end(1):]
        return before_head + mj_head + process_brand_name(after_head, dark_mode=dark_mode)

    # The footer sits on the blue brand surface, where the regular blue "Open"
    # and black "Mates" are unreadable. The footer sentence is marked in
    # footer.mjml; its brand name stays white. (The older mj-section pattern
    # below never matches final HTML, where sections are already tables.)
    footer_line = re.compile(r'(<span class="footer-brand-line">)(.*?)(</span>)', flags=re.DOTALL)
    footer_brand = ('<a href="https://openmates.org" target="_blank" style="color: #FFFFFF; text-decoration: none;">'
                    '<span style="color: #FFFFFF;">Open</span><span style="color: #FFFFFF;">Mates</span></a>')
    content = footer_line.sub(lambda m: m.group(1) + m.group(2).replace("OpenMates", footer_brand) + m.group(3), content)

    # Determine the color for "Mates" based on dark mode for regular occurrences
    mates_color = "#e6e6e6" if dark_mode else "#000000"
    
    # First, handle OpenMates in footer sections with special colors
    footer_pattern = r'(<mj-section[^>]*css-class="footer"[^>]*>.*?)OpenMates(.*?</mj-section>)'
    footer_replacement = r'\1<a href="https://openmates.org" target="_blank" style="text-decoration: none;">' \
                        r'<span style="color: #FFFFFF;">Open</span><span style="color: #1C1C1C;">Mates</span></a>\2'
    
    # Replace "OpenMates" in footer sections with the special styling
    content = re.sub(footer_pattern, footer_replacement, content, flags=re.DOTALL)
    
    # Create regular replacement with inline styling for non-footer occurrences
    regular_replacement = f'<a href="https://openmates.org" target="_blank" style="text-decoration: none;">' \
                         f'<mark>Open</mark><span style="color: {mates_color};">Mates</span></a>'

    # Only replace "OpenMates" in text nodes — skip occurrences inside HTML
    # tags (attribute values, href, alt) and inside existing <a> elements
    # (e.g. the CTA button) to avoid nested anchors and mangled text.
    def _replace_outside_tags(html: str) -> str:
        result = []
        pos = 0
        while pos < len(html):
            if html[pos] == '<':
                if html[pos:pos+2] == '<a' or html[pos:pos+2] == '<A':
                    # Skip entire <a ...>...</a> block
                    close = re.search(r'</a\s*>', html[pos:], re.IGNORECASE)
                    if close:
                        end = pos + close.end()
                        result.append(html[pos:end])
                        pos = end
                        continue
                end = html.find('>', pos)
                if end == -1:
                    result.append(html[pos:])
                    break
                result.append(html[pos:end+1])
                pos = end + 1
            else:
                # Text node — find next tag
                next_tag = html.find('<', pos)
                if next_tag == -1:
                    next_tag = len(html)
                text = html[pos:next_tag]
                result.append(text.replace("OpenMates", regular_replacement))
                pos = next_tag
        return ''.join(result)

    content = _replace_outside_tags(content)

    return content

def process_mark_tags(content: str) -> str:
    """
    Replace all mark tags with spans that have inline styling
    Use stronger styling to ensure background is removed
    
    Args:
        content: HTML content
        
    Returns:
        Processed HTML content
    """
    # Pattern to match <mark>content</mark>
    pattern = r'<mark>(.*?)<\/mark>'
    
    # Replace with a span that has the desired styling with !important to ensure it overrides browser defaults
    replacement = r'<span style="color: #4867CD !important; background-color: transparent !important; background: none !important;">\1</span>'
    
    # Perform the replacement
    processed_content = re.sub(pattern, replacement, content)
    
    return processed_content

def process_link_tags(content: str) -> str:
    """
    Add custom styling to all anchor tags
    
    Args:
        content: HTML content
        
    Returns:
        Processed HTML content
    """
    # Pattern to match <a> tags
    pattern = r'<a\s+([^>]*?)>(.*?)<\/a>'
    
    def style_link(match):
        attrs = match.group(1)
        link_content = match.group(2)
        
        # Check if this is our brand link by looking for the "Open" in blue
        if 'style="color: #4867CD; background-color: unset;"' in link_content:
            # This is our brand link, don't add color to the entire link
            if 'style="' in attrs:
                attrs = attrs.replace('style="', 'style="text-decoration: none; ')
            else:
                attrs += ' style="text-decoration: none;"'
        else:
            # For regular links, apply blue color and no underline
            if 'style="' in attrs:
                attrs = attrs.replace('style="', 'style="color: #4867CD; text-decoration: none; ')
            else:
                attrs += ' style="color: #4867CD; text-decoration: none;"'
        
        return f'<a {attrs}>{link_content}</a>'
    
    # Perform the replacement
    processed_content = re.sub(pattern, style_link, content)
    
    return processed_content


def process_design_links(content: str, dark_mode: bool = False) -> str:
    """
    Give links inside translated texts the look of the shared email blocks.

    Links written by components/blocks.mjml carry a class and stay untouched.
    Translations contain plain or older inline-styled anchors; those get the
    same class, so the dark-mode rules reach them too.
    """
    color = "#aebdff" if dark_mode else "#3b59bd"

    def restyle(match: re.Match) -> str:
        attrs = match.group(1)
        if re.search(r'\sclass=', attrs):
            return match.group(0)
        attrs = re.sub(r"""\sstyle=("[^"]*"|'[^']*')""", "", attrs)
        return f'<a class="a"{attrs} style="color:{color};text-decoration:underline">'

    return re.sub(r"<a(\s[^>]*)>", restyle, content)
