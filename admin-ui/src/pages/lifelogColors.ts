// One colour per kind, shared by the 24-hour strip and the episode timeline. Kinds are ranked by name; past the palette they repeat.
export const KIND_PALETTE = ['blue', 'teal', 'orange', 'grape', 'red', 'lime', 'cyan', 'pink', 'yellow', 'indigo'];
export const NO_KIND = 'unknown';
export const kindColorOf = (kinds: string[], kind: string) => (kind === NO_KIND ? 'gray' : KIND_PALETTE[kinds.filter((k) => k !== NO_KIND).indexOf(kind) % KIND_PALETTE.length]);
