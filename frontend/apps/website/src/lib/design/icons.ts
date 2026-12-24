/** Line icons from the approved website drawing, plus the button icons of design version 13. */
export const icons = {
  all: '<path d="M12 3l9 5-9 5-9-5zM3 12.500l9 5 9-5M3 17l9 5 9-5"/>',
  release: '<path d="M12 3c4 2 5.500 6 5.500 10l-2.500 3H9l-2.500-3c0-4 1.500-8 5.500-10zM10 19.500l2 2 2-2"/><circle cx="12" cy="10" r="1.600"/>',
  blog: '<path d="M4 20l1-5L16.500 3.500a2.100 2.100 0 014 4L9 19z"/>',
  social: '<path d="M4 5h16v11H9l-5 4z"/>',
  press: '<path d="M4 5h13v14H6a2 2 0 01-2-2zM17 9h3v8a2 2 0 01-2 2M8 9h5M8 13h5"/>',
  dl: '<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
  ml: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4 7l8 6 8-6"/>',
  bell: '<path d="M6 16v-5a6 6 0 0112 0v5l1.500 2h-15zM10 21h4"/>',
  cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  out: '<path d="M8 5h11v11M19 5L5 19"/>',
  cup: '<path d="M4 9h13v6a5 5 0 01-5 5H9a5 5 0 01-5-5zM17 10h1.500a2.500 2.500 0 010 5H17M8 3v2.500M12.500 3v2.500"/>',
  question: '<circle cx="12" cy="12" r="8.500"/><path d="M9.700 9.500a2.400 2.400 0 114 2c-1 .700-1.700 1.200-1.700 2.300M12 17h.01"/>',
  pen: '<path d="M4 20l1-5L16.500 3.500a2.100 2.100 0 014 4L9 19z"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
  flow: '<path d="M12 4v5M12 9c0 4-6 3-6 8v3M12 9c0 4 6 3 6 8v3"/>',
  moon: '<path d="M20 14.500A8.500 8.500 0 119.500 4 6.800 6.800 0 0020 14.500z"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="3"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  devices: '<rect x="3" y="5" width="13" height="10" rx="2"/><path d="M2 19h11"/><rect x="16" y="9" width="6" height="11" rx="2"/>',
  check: '<path d="M5 12.5l4.500 4.500L19 7.500"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14"/>',
  euro: '<circle cx="12" cy="12" r="8.500"/><path d="M15 9a4 4 0 100 6M7.500 11h5M7.500 13.500h5"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  leave: '<path d="M13.500 4.500h6v6M19.500 4.500L11 13M17.500 14v3.500a2.500 2.500 0 01-2.500 2.500H7a2.500 2.500 0 01-2.500-2.500v-8A2.500 2.500 0 017 7h3"/>',
  globe: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c2.500 2.500 3.500 5.300 3.500 8.500s-1 6-3.500 8.500c-2.500-2.500-3.500-5.300-3.500-8.500s1-6 3.500-8.500z"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  github: '<path d="M12 2a10 10 0 00-3.200 19.500c.500.100.700-.200.700-.500v-1.800c-2.800.600-3.400-1.200-3.400-1.200-.500-1.100-1.100-1.500-1.100-1.500-.900-.600.100-.600.100-.600 1 .100 1.500 1 1.500 1 .900 1.500 2.400 1.100 2.900.800.100-.600.400-1.100.600-1.300-2.200-.300-4.600-1.100-4.600-5 0-1.100.400-2 1-2.700-.100-.200-.400-1.300.100-2.600 0 0 .900-.300 2.800 1a9.600 9.600 0 015 0c1.900-1.300 2.800-1 2.800-1 .500 1.300.200 2.400.100 2.600.600.700 1 1.600 1 2.700 0 3.900-2.300 4.700-4.600 5 .400.300.700.900.700 1.900V21c0 .300.200.600.700.500A10 10 0 0012 2z"/>',
} as const;

export type IconName = keyof typeof icons;

/** Official channels in the order of the drawing. */
export const socialChannels: ReadonlyArray<{ label: string; href: string; icon: string }> = [
  { label: 'Mastodon', href: 'https://mastodon.social/@OpenMates', icon: '<path d="M6 20c-2-1.500-2-4-2-8s.500-7 3-8 7.500-1 10 0 3 3.500 3 7-1.500 5-4 5-5 .300-7-.200c.200 2.200 3 2.700 6 2.200M8.500 12.500V9.500a1.800 1.800 0 013.500 0V11M12 9.500a1.800 1.800 0 013.500 0v3"/>' },
  { label: 'Bluesky', href: 'https://bsky.app/profile/openmates.bsky.social', icon: '<path d="M12 11C10.500 8 7 5 5 4.500 3.300 4 3 5 3.300 7.500 3.700 11 4.500 12.500 8 12.500c-3 .500-4 2-2 4 2.500 2.500 5 1 6-2.500 1 3.500 3.500 5 6 2.500 2-2 1-3.500-2-4 3.500 0 4.300-1.500 4.700-5C21 5 20.700 4 19 4.500 17 5 13.500 8 12 11z"/>' },
  { label: 'Instagram', href: 'https://instagram.com/openmates_official', icon: '<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.600"/><path d="M16.500 7.500h.01"/>' },
  { label: 'Pixelfed', href: 'https://pixelfed.social/@openmates', icon: '<circle cx="12" cy="12" r="8.500"/><path d="M10 17V8h3.500a2.800 2.800 0 010 5.600H10"/>' },
  { label: 'Discord', href: 'https://discord.gg/bHtkxZB5cc', icon: '<path d="M8 17l-1.500 2.500C4.500 19 3 17.500 3 17.500 3 12 5 6.500 5 6.500 7 5 9 4.800 9 4.800l.600 1.200a13 13 0 014.800 0L15 4.800s2 .200 4 1.700c0 0 2 5.500 2 11 0 0-1.500 1.500-3.500 2L16 17M7.500 16c3 1.500 6 1.500 9 0M9.500 11.500h.01M14.500 11.500h.01"/>' },
  { label: 'Meetup', href: 'https://www.meetup.com/openmates-meetup-group/', icon: '<circle cx="9" cy="8.500" r="3"/><path d="M3.500 19a5.500 5.500 0 0111 0M15.500 5.800a3 3 0 010 5.400M17 14.500a5.500 5.500 0 013.500 4.500"/>' },
  { label: 'GitHub', href: 'https://github.com/glowingkitty/OpenMates', icon: '<path d="M9 19c-4 1.300-4-2-6-2.500M15 21.500v-3.600c0-1-.300-1.700-.800-2.200 2.900-.300 5.800-1.400 5.800-6.200a4.800 4.800 0 00-1.300-3.300 4.500 4.500 0 00-.100-3.300s-1-.300-3.600 1.300a12.500 12.500 0 00-6 0C6.500 2.600 5.400 2.900 5.400 2.900a4.500 4.500 0 00-.100 3.300A4.800 4.800 0 004 9.500c0 4.800 2.900 5.900 5.800 6.200-.500.500-.800 1.200-.800 2.200v3.600"/>' },
];
