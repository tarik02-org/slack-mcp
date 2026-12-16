/**
 * The few HTML pages of hosted sign-in: consent, signed in, and failure. Self-contained (no scripts,
 * no external styles); every interpolated value is escaped here.
 */
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { escape } from "html-escaper";

const styles = `
:root{color-scheme:light dark;--bg:#f4f2f5;--card:#fff;--text:#1d1c1d;--muted:#616061;--line:#e8e6e9;
--accent:#4a154b;--accent-text:#fff;--ok:#007a5a;--bad:#e01e5a;--tile:#ece7ee}
@media (prefers-color-scheme:dark){:root{--bg:#141215;--card:#1f1d21;--text:#f2f0f3;--muted:#a3a0a6;
--line:#333036;--accent:#e8d5ea;--accent-text:#2a0d2b;--ok:#2bac76;--bad:#f2638e;--tile:#2d2930}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;background:var(--bg);color:var(--text);
font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;background:var(--card);border:1px solid var(--line);border-radius:18px;
padding:2rem;box-shadow:0 1px 2px rgb(0 0 0/.04),0 12px 40px rgb(0 0 0/.08)}
h1{font-size:1.3rem;line-height:1.3;margin:1.25rem 0 .35rem;text-align:center;letter-spacing:-.01em;overflow-wrap:anywhere}
.sub{color:var(--muted);text-align:center;margin:0 0 1.5rem;overflow-wrap:anywhere}
.pair{display:flex;align-items:center;justify-content:center;gap:.75rem}
.dots{display:flex;gap:4px}.dots i{width:4px;height:4px;border-radius:50%;background:var(--line)}
.tile{width:56px;height:56px;border-radius:14px;display:grid;place-items:center;background:var(--tile) center/cover no-repeat;
font-weight:700;font-size:1.4rem;color:var(--muted);flex:none}
.tile.small{width:32px;height:32px;border-radius:50%;font-size:.9rem;background-color:var(--card)}
.badge{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;margin:0 auto;color:#fff}
.badge.ok{background:var(--ok)}.badge.bad{background:var(--bad)}
ul{list-style:none;margin:0 0 1.5rem;padding:0;border:1px solid var(--line);border-radius:12px}
li{display:flex;gap:.75rem;padding:.75rem 1rem;align-items:flex-start}li+li{border-top:1px solid var(--line)}
li svg{flex:none;margin-top:3px;color:var(--ok)}
li b{display:block;font-weight:600}li span{color:var(--muted);font-size:.9rem}
.who{display:flex;align-items:center;gap:.75rem;padding:.75rem 1rem;margin:0 0 1.5rem;background:var(--tile);border-radius:12px}
.who span{color:var(--muted);font-size:.85rem;display:block}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:.75rem}
form{margin:0}
button{width:100%;font:inherit;font-weight:600;padding:.75rem 1rem;border-radius:10px;cursor:pointer;
border:1px solid var(--line);background:transparent;color:var(--text);transition:filter .15s,background .15s}
button:hover{background:var(--tile)}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-text)}
button.primary:hover{filter:brightness(1.15)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.note{color:var(--muted);font-size:.8rem;text-align:center;margin:1.25rem 0 0;overflow-wrap:anywhere}
`;

const slackMark = `<svg width="30" height="30" viewBox="0 0 122.8 122.8" aria-hidden="true">
<path d="M25.8 77.6a12.9 12.9 0 1 1-12.9-12.9h12.9v12.9zm6.5 0a12.9 12.9 0 1 1 25.8 0v32.3a12.9 12.9 0 1 1-25.8 0V77.6z" fill="#e01e5a"/>
<path d="M45.2 25.8a12.9 12.9 0 1 1 12.9-12.9v12.9H45.2zm0 6.5a12.9 12.9 0 1 1 0 25.8H12.9a12.9 12.9 0 1 1 0-25.8h32.3z" fill="#36c5f0"/>
<path d="M97 45.2a12.9 12.9 0 1 1 12.9 12.9H97V45.2zm-6.5 0a12.9 12.9 0 1 1-25.8 0V12.9a12.9 12.9 0 1 1 25.8 0v32.3z" fill="#2eb67d"/>
<path d="M77.6 97a12.9 12.9 0 1 1-12.9 12.9V97h12.9zm0-6.5a12.9 12.9 0 1 1 0-25.8h32.3a12.9 12.9 0 1 1 0 25.8H77.6z" fill="#ecb22e"/>
</svg>`;

const check = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const okBadge = `<div class="badge ok"><svg width="28" height="28" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;
const badBadge = `<div class="badge bad"><svg width="28" height="28" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v5.5M8 12.2v.3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>`;

const page = (title: string, body: string, status: number) =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="referrer" content="no-referrer"><title>${escape(title)}</title><style>${styles}</style>` +
      `<body><main>${body}</main></body></html>`,
    { status, contentType: "text/html; charset=utf-8", headers: { "cache-control": "no-store" } },
  );

/**
 * A picture as a tile's background, over the name's first letter (which shows while it loads or
 * when it fails). Only https: a client registers its own logo, so nothing else is fetched.
 */
const tile = (name: string, image: string | undefined, small = false) => {
  const letter = escape(Array.from(name.trim())[0]?.toUpperCase() ?? "?");
  const url = image === undefined ? undefined : URL.parse(image);
  // `href` percent-encodes quotes and whitespace, so it stays inside the CSS string.
  const background = url?.protocol === "https:" ? ` style="background-image:url(&quot;${escape(url.href)}&quot;)"` : "";
  return `<div class="tile${small ? " small" : ""}"${background}>${background === "" ? letter : ""}</div>`;
};

/**
 * What the scopes let the client do, in words, most significant first. Identity scopes read as one
 * line; a scope not listed here shows by its name.
 */
const grants: ReadonlyArray<{
  readonly scopes: ReadonlyArray<string>;
  readonly title: string;
  readonly detail: string;
}> = [
  {
    scopes: ["mcp"],
    title: "Use Slack as you",
    detail: "Read, search and post messages, react, and manage files and subscriptions through this server.",
  },
  {
    scopes: ["openid", "profile", "email"],
    title: "Know who you are",
    detail: "Your name, picture and email address from Slack.",
  },
  { scopes: ["offline_access"], title: "Stay connected", detail: "Keep access without asking you to sign in again." },
];

const describe = (scopes: ReadonlyArray<string>) => [
  ...grants.filter((grant) => grant.scopes.some((scope) => scopes.includes(scope))),
  ...scopes
    .filter((scope) => !grants.some((grant) => grant.scopes.includes(scope)))
    .map((scope) => ({ title: scope, detail: "" })),
];

export interface Consent {
  /** The client's own name, or its id when it registered none. */
  readonly client: string;
  readonly clientUri: string | undefined;
  readonly clientIcon: string | undefined;
  readonly scopes: ReadonlyArray<string>;
  readonly user: { readonly name: string; readonly image: string | undefined } | null;
  /** The host the answer is sent back to. */
  readonly returnsTo: string | undefined;
  /** The signed authorization the form posts back, as Better Auth handed it over. */
  readonly oauthQuery: string;
}

export const consentPage = (consent: Consent) => {
  const client = escape(consent.client);
  const clientHost = consent.clientUri === undefined ? undefined : URL.parse(consent.clientUri)?.host;
  const items = describe(consent.scopes).map(
    ({ title, detail }) => `<li>${check}<div><b>${escape(title)}</b><span>${escape(detail)}</span></div></li>`,
  );
  const form = (accept: boolean, label: string, primary: boolean) =>
    `<form method="post"><input type="hidden" name="oauth_query" value="${escape(consent.oauthQuery)}">` +
    `<input type="hidden" name="accept" value="${accept}">` +
    `<button${primary ? ' class="primary"' : ""}>${label}</button></form>`;
  return page(
    "Allow access to Slack",
    `<div class="pair">${tile(consent.client, consent.clientIcon)}<div class="dots"><i></i><i></i><i></i></div>` +
      `<div class="tile">${slackMark}</div></div>` +
      `<h1>${client} wants to use your Slack</h1>` +
      `<p class="sub">${clientHost === undefined ? "It will be able to:" : `${escape(clientHost)} · it will be able to:`}</p>` +
      (items.length === 0 ? "" : `<ul>${items.join("")}</ul>`) +
      (consent.user === null
        ? ""
        : `<div class="who">${tile(consent.user.name, consent.user.image, true)}<div><span>Signed in as</span>` +
          `<b>${escape(consent.user.name)}</b></div></div>`) +
      `<div class="actions">${form(false, "Deny", false)}${form(true, "Allow", true)}</div>` +
      (consent.returnsTo === undefined
        ? ""
        : `<p class="note">Your answer goes back to <b>${escape(consent.returnsTo)}</b>. Allow only if you started this there.</p>`),
    200,
  );
};

export const signedInPage = () =>
  page(
    "Signed in",
    `${okBadge}<h1>You're signed in</h1><p class="sub" style="margin:0">Signed in with Slack. You can close this tab.</p>`,
    200,
  );

export const failurePage = (message: string, status: number) =>
  page(
    "Sign-in failed",
    `${badBadge}<h1>Sign-in failed</h1><p class="sub" style="margin:0">${escape(message)}</p>`,
    status,
  );
