const RELEASES_URL = "https://api.github.com/repos/glowingkitty/OpenMates/releases?per_page=100";
// Public release feed. Not subject to the anonymous REST API limit of 60
// requests per hour per IP, which many installs behind one shared network
// address (an event, a company NAT) exhaust quickly. Drafts never appear in it.
const RELEASE_FEED_URL = "https://github.com/glowingkitty/OpenMates/releases.atom";
const RELEASE_TAG_IN_FEED = /\/releases\/tag\/([^"<\s]+)/g;
const EXACT_RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

type GitHubRelease = {
  draft?: boolean;
  tag_name?: string;
};

export function selectLatestStableReleaseTag(payload: unknown): string {
  if (!Array.isArray(payload)) throw new Error("GitHub returned invalid release metadata.");
  const candidates = payload.flatMap((item): Array<{ tag: string; version: number[] }> => {
    if (!item || typeof item !== "object") return [];
    const release = item as GitHubRelease;
    if (release.draft !== false || typeof release.tag_name !== "string") return [];
    const match = EXACT_RELEASE_TAG.exec(release.tag_name);
    return match
      ? [{ tag: release.tag_name, version: match.slice(1).map((part) => Number(part)) }]
      : [];
  });
  candidates.sort((left, right) => {
    for (let index = 0; index < 3; index += 1) {
      const difference = right.version[index] - left.version[index];
      if (difference !== 0) return difference;
    }
    return 0;
  });
  if (!candidates[0]) {
    throw new Error("No verified stable OpenMates release is published on GitHub.");
  }
  return candidates[0].tag;
}

/** Resolve the newest exact release tag from the public release feed. */
export async function resolveFromReleaseFeed(fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(RELEASE_FEED_URL, {
    headers: { "User-Agent": "openmates-cli" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`release feed answered HTTP ${response.status}`);
  const tags = [...(await response.text()).matchAll(RELEASE_TAG_IN_FEED)].map((match) => match[1]);
  return selectLatestStableReleaseTag(tags.map((tag_name) => ({ draft: false, tag_name })));
}

export async function resolveStableImageTag(
  fetcher: typeof fetch = fetch,
  env: Record<string, string | undefined> = process.env,
  warn: (message: string) => void = (message) => console.error(message),
): Promise<string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "openmates-cli",
  };
  const token = env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetcher(RELEASES_URL, { headers, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error(
      `Could not resolve the stable OpenMates release from GitHub: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.status === 403 || response.status === 429) {
    warn(`GitHub's release API refused the request (HTTP ${response.status}, usually its hourly limit per network). Using the public release feed instead.`);
    try {
      return await resolveFromReleaseFeed(fetcher);
    } catch (error) {
      throw new Error(
        `Could not resolve the stable OpenMates release from GitHub (API HTTP ${response.status}; ${error instanceof Error ? error.message : String(error)}). ` +
        "Set GITHUB_TOKEN, or pass an exact release with --image-tag vX.Y.Z.",
      );
    }
  }
  if (!response.ok) {
    throw new Error(`Could not resolve the stable OpenMates release from GitHub (HTTP ${response.status}). Pass an exact release with --image-tag vX.Y.Z.`);
  }
  return selectLatestStableReleaseTag(await response.json());
}
