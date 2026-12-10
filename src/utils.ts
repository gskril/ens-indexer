import { ByteArray, bytesToString, Hex, keccak256, labelhash as hashLabel, namehash } from 'viem'

export function getNodeFromParentNodeAndLabelhash(
  parentNode: Hex,
  labelhash: Hex
) {
  return keccak256((parentNode + labelhash.split('0x')[1]) as Hex)
}

// Safe to use Registrar Controllers since those are only for .eth
export function getEth2LdNodeFromLabelhash(labelhash: Hex) {
  const parent = 'eth'
  const parentNode = namehash(parent)

  return getNodeFromParentNodeAndLabelhash(parentNode, labelhash)
}

/**
 * Whether a label can be shown as text. Same rule as the ENS subgraph: a NUL can't be stored in
 * Postgres, and '.', '[' or ']' would make the name ambiguous (e.g. 'a.b' looks like two labels).
 * The label must also hash to `labelhash`: raw bytes that aren't valid UTF-8 decode lossily (to
 * U+FFFD), and the decoded text would then name a different label.
 */
export function isValidLabel(label: string, labelhash: Hex) {
  if (/[\0.[\]]/.test(label)) return false
  // Lossy decoding only ever produces U+FFFD, so the (slower) hash check is only needed then.
  return !label.includes('\ufffd') || hashLabel(label) === labelhash.toLowerCase()
}

/** The label as text, or its encoded labelhash (`[<hash without 0x>]`) if it isn't valid, as the ENS subgraph does. */
export function displayLabel(label: string, labelhash: Hex = hashLabel(label)) {
  return isValidLabel(label, labelhash) ? label : `[${labelhash.slice(2)}]`
}

/** The values to store for a label: `label` is null when it isn't valid, `name` uses the encoded form. */
export function labelFields(label: string, labelhash: Hex, parentName: string) {
  const valid = isValidLabel(label, labelhash)
  const shown = valid ? label : `[${labelhash.slice(2)}]`
  return { label: valid ? label : null, name: parentName ? `${shown}.${parentName}` : shown }
}

// Decode a DNS-encoded name. Labels that aren't valid as text (see isValidLabel) are written as
// their encoded labelhash, hashed from the raw label bytes.
export function bytesToPacket(bytes: ByteArray): string {
  return decodeDnsName(bytes).map((l) => displayLabel(l.label, l.labelhash)).join('.')
}

/** Each label of a DNS-encoded name, with its labelhash taken from the raw bytes. */
export function decodeDnsName(bytes: ByteArray): { label: string; labelhash: Hex }[] {
  let offset = 0
  const labels: { label: string; labelhash: Hex }[] = []

  while (offset < bytes.length) {
    const len = bytes[offset]!
    if (len === 0) break

    const raw = bytes.subarray(offset + 1, offset + len + 1)
    labels.push({ label: bytesToString(raw), labelhash: keccak256(raw) })
    offset += len + 1
  }

  return labels
}
