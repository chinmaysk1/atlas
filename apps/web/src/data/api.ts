// The one typed client the app talks to the server through.
import { createClient, type AtlasClient } from '@atlas/core/api';

export let atlas: AtlasClient = createClient((input, init) => fetch(input, init));

/** Swaps the client (dev builds only: the in-memory fake server while the real routes are missing). */
export function setClient(c: AtlasClient) {
  atlas = c;
}
