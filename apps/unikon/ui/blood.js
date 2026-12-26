export function nameTemplate(source, name) {
  return source.replaceAll("automaton_name", name);
}

export function automatonIn(source) {
  const m = /@temper\.app\([^)]*(?:name:\s*)?"(\w+)"/.exec(source);
  return m ? m[1] : "";
}

function insertAfter(text, pattern, added) {
  const found = pattern.exec(text);
  if (!found) return null;
  const at = found.index + found[0].length;
  return text.slice(0, at) + added + text.slice(at);
}

function freeName(source, base) {
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base}_${n}`;
    if (!new RegExp(`\\b${name}\\b`).test(source)) return name;
  }
}

function withCount(source, record, { field, move, change, initial, says, rule }) {
  const structRe = record
    ? new RegExp(`@derive\\(temper\\.Entity\\)[\\s\\S]*?pub struct (${record})\\s*\\{`)
    : /@derive\(temper\.Entity\)[\s\S]*?pub struct (\w+)\s*\{/;
  const sm = structRe.exec(source);
  if (!sm) return null;
  const recName = sm[1];
  let text = insertAfter(source, structRe, `\n    @temper.initial(${initial})\n    pub ${field}: i64,`);
  if (text === null) return null;

  // Initialize field in struct literals for this record.
  text = text.replace(new RegExp(`(${recName}\\s*\\{)(?=\\s*(?!\\.\\.)\\w+\\s*:)`, "g"), `$1\n            ${field}: ${initial},`);

  // Insert move and invariant before the closing brace of `impl <recName> { ... }`.
  const implStart = text.search(new RegExp(`impl\\s+${recName}\\s*\\{`));
  if (implStart < 0) return null;
  let depth = 0, implEnd = -1;
  for (let i = text.indexOf("{", implStart); i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) { implEnd = i; break; }
    }
  }
  if (implEnd < 0) return null;
  const added = `
    @temper.action
    pub fn ${move}(mut self) {
        self.${field} = self.${field} ${change}
    }

    @temper.invariant("${rule}")
    pub fn ${field}_never_negative(self) -> bool {
        self.${field} >= 0
    }
`;
  text = text.slice(0, implEnd) + added + text.slice(implEnd);

  const permits = new RegExp(`(on ${recName} moves \\[)`, "g");
  if (!permits.test(text)) return null;
  text = text.replace(permits, `$1${move}, `);
  return { source: text, record: recName, field, move, says };
}

export function addCheers(source, record) {
  const field = freeName(source, "cheers");
  const move = field.replace("cheers", "cheer");
  return withCount(source, record, {
    field, move, change: "+ 1", initial: 0,
    says: `Add a count of ${field} and the move ${move}`,
    rule: "The cheers never drop below zero.",
  });
}

export function addBrokenCredit(source, record) {
  const field = freeName(source, "credit");
  const move = field.replace("credit", "spend_credit");
  return withCount(source, record, {
    field, move, change: "- 1", initial: 1,
    says: `Spend ${field} with no check that any is left`,
    rule: "Nobody spends more credit than there is.",
  });
}
