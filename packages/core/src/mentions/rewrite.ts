/** Outgoing mentions: `@handle` becomes `<@U…>` when exactly one workspace member answers to it. */

export interface Member {
  readonly id: string;
  /** Handles the member answers to: username, display name (without spaces). */
  readonly names: ReadonlyArray<string>;
}

/** `@name` not preceded by a word character, `<`, or another `@` (so emails and `<@U…>` stay). */
const mention = /(?<![\w<@])@([\w.-]*\w)/g;
/** Code spans and blocks keep their text. */
const code = /```[\s\S]*?```|`[^`\n]*`/g;

const normalize = (name: string) => name.replace(/\s+/g, "").toLowerCase();

/** Every member a lowercase handle resolves to. */
export const directoryOf = (members: ReadonlyArray<Member>): ReadonlyMap<string, ReadonlySet<string>> => {
  const index = new Map<string, Set<string>>();
  for (const member of members) {
    for (const name of member.names) {
      const key = normalize(name);
      if (key !== "") {
        index.set(key, (index.get(key) ?? new Set()).add(member.id));
      }
    }
  }
  return index;
};

const rewritePlain = (text: string, directory: ReadonlyMap<string, ReadonlySet<string>>) =>
  text.replace(mention, (whole, name: string) => {
    const ids = directory.get(name.toLowerCase());
    const [only] = ids === undefined ? [] : [...ids];
    return ids?.size === 1 && only !== undefined ? `<@${only}>` : whole;
  });

/** `text` with each uniquely resolvable `@name` outside code replaced by `<@U…>`; others stay as written. */
export const rewriteMentions = (text: string, directory: ReadonlyMap<string, ReadonlySet<string>>) => {
  let result = "";
  let last = 0;
  for (const match of text.matchAll(code)) {
    result += rewritePlain(text.slice(last, match.index), directory) + match[0];
    last = match.index + match[0].length;
  }
  return result + rewritePlain(text.slice(last), directory);
};
