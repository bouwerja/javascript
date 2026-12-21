/**
 * Syntax highlighting for the code blocks in the documentation.
 *
 * Deliberately small: it colours comments, strings, keywords, numbers and a
 * few language-specific tokens, which is all the examples need. Every piece
 * of text is HTML-escaped, so code can never inject markup into the page.
 *
 * Each rule is [token class, sticky regular expression]. At every position
 * the first rule that matches wins; anything else is copied as plain text.
 */

const JS_KEYWORDS =
  "async|await|break|case|catch|class|const|continue|default|delete|else|export|extends|finally|for|from|function|if|import|in|instanceof|let|new|of|return|static|super|switch|this|throw|try|typeof|var|while|yield";

const LANGUAGES = {
  js: [
    ["comment", /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
    ["string", /`(?:\\[\s\S]|[^\\`])*`|"(?:\\.|[^\\"\n])*"|'(?:\\.|[^\\'\n])*'/y],
    ["keyword", new RegExp(`(?:${JS_KEYWORDS})(?![\\w$])`, "y")],
    ["literal", /(?:true|false|null|undefined)(?![\w$])/y],
    ["number", /\d[\d_]*(?:\.\d+)?n?(?![\w$])/y],
    ["function", /[A-Za-z_$][\w$]*(?=\s*\()/y],
  ],

  json: [
    ["property", /"(?:\\.|[^\\"\n])*"(?=\s*:)/y],
    ["string", /"(?:\\.|[^\\"\n])*"/y],
    ["number", /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y],
    ["literal", /(?:true|false|null)(?![\w$])/y],
  ],

  bash: [
    ["comment", /(?<=^|\s)#[^\n]*/my],
    ["string", /"(?:\\.|[^\\"])*"|'[^']*'/y],
    ["variable", /\$\{[^}\n]+\}|\$[A-Za-z_]\w*/y],
    [
      "keyword",
      /(?<=^|[\s|&;(])(?:npm|npx|node|curl|curl\.exe|cp|copy|mv|bash|jq|find|grep|git|pm2|nvm|cd|ls|export|echo|mkdir|set)(?![\w.-])/my,
    ],
    ["property", /(?<=\s)--?[A-Za-z][\w-]*/y],
  ],

  sql: [
    ["comment", /--[^\n]*/y],
    ["string", /'(?:''|[^'])*'/y],
    [
      "keyword",
      /(?:select|from|where|and|or|not|null|insert|into|values|update|set|delete|order|by|asc|desc|limit|offset|join|left|on|in|for|create|table|index|default|primary|key)(?![\w$])/iy,
    ],
    ["number", /\d+(?:\.\d+)?(?![\w$])/y],
  ],

  env: [
    ["comment", /(?<=^)#[^\n]*/my],
    ["property", /(?<=^)[A-Za-z_][\w]*(?==)/my],
    ["string", /(?<==)[^\n]+/y],
  ],

  http: [
    ["keyword", /(?<=^)(?:GET|POST|PUT|PATCH|DELETE|HTTP\/[\d.]+)(?=\s)/my],
    ["number", /(?<=^HTTP\/[\d.]+ )\d{3}/my],
    ["property", /(?<=^)[A-Za-z][\w-]*(?=: )/my],
  ],

  nginx: [
    ["comment", /#[^\n]*/y],
    ["string", /"(?:\\.|[^\\"\n])*"|'(?:\\.|[^\\'\n])*'/y],
    ["variable", /\$[A-Za-z_]\w*/y],
    ["keyword", /(?<=^\s*)[a-z_]+(?=[\s;])/my],
  ],

  text: [],
};

const ALIASES = {
  javascript: "js",
  sh: "bash",
  shell: "bash",
  dotenv: "env",
};

/** Every language name a code block may use (``` followed by one of these). */
export const SUPPORTED_LANGUAGES = Object.freeze([
  ...Object.keys(LANGUAGES),
  ...Object.keys(ALIASES),
]);

const IDENTIFIER = /[A-Za-z_$][\w$]*/y;

/** Returns the code as HTML, with tokens wrapped in <span class="tok-…">. */
export function highlight(code, language = "text") {
  const rules = LANGUAGES[ALIASES[language] ?? language] ?? [];
  let html = "";
  let plain = "";
  let position = 0;

  const flushPlain = () => {
    html += escapeHtml(plain);
    plain = "";
  };

  while (position < code.length) {
    let matched = false;

    for (const [tokenClass, pattern] of rules) {
      pattern.lastIndex = position;
      const match = pattern.exec(code);
      if (match && match[0].length > 0) {
        flushPlain();
        html += `<span class="tok-${tokenClass}">${escapeHtml(match[0])}</span>`;
        position += match[0].length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Copy whole words as plain text, so keywords are never found inside them.
    IDENTIFIER.lastIndex = position;
    const word = IDENTIFIER.exec(code);
    if (word) {
      plain += word[0];
      position += word[0].length;
    } else {
      plain += code[position];
      position += 1;
    }
  }

  flushPlain();
  return html;
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
