export const sameAccount = (found: string, pinned: string) =>
  found.trim().toLowerCase() === pinned.toLowerCase();
