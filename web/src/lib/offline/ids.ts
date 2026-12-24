const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
// The largest multiple of the alphabet's length that fits in a byte; bytes above it are
// dropped so every character stays equally likely.
const UNBIASED_LIMIT = Math.floor(256 / ALPHABET.length) * ALPHABET.length;

/**
 * An ID for a memo or attachment, made in the browser so a create can be retried safely:
 * the server answers a repeated ID with AlreadyExists instead of making a second copy.
 * It matches the format `memo_id` and `attachment_id` accept. `crypto.getRandomValues`
 * is used, not `randomUUID`, because it also works on a plain-HTTP origin.
 */
export function newResourceId(length = 22): string {
  let id = "";
  const bytes = new Uint8Array(length * 2);
  while (id.length < length) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < UNBIASED_LIMIT && id.length < length) id += ALPHABET[byte % ALPHABET.length];
    }
  }
  return id;
}
