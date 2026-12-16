/** The item id in a page address (`/?item=<id>`, what a reminder notification opens), or null. */
export function itemFromSearch(search: string): string | null {
  const id = new URLSearchParams(search).get('item');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
