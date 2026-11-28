"use strict";
/**
 * Zero-dependency YAML parser covering the Hermes `config.yaml` / `hermes_models.yaml` subset:
 * nested maps, sequences (including map items), flow `{}` / `[]`, quoted/unquoted scalars, booleans,
 * numbers, null, and comments.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseYaml = parseYaml;
function isEscaped(str, index) {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && str[i] === '\\'; i--) {
        backslashes += 1;
    }
    return backslashes % 2 === 1;
}
function stripInlineComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'" && !inDouble) {
            if (inSingle && line[i + 1] === "'") {
                i++;
                continue;
            }
            inSingle = !inSingle;
            continue;
        }
        if (ch === '"' && !inSingle) {
            if (isEscaped(line, i))
                continue;
            inDouble = !inDouble;
            continue;
        }
        if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
            return line.slice(0, i).trimEnd();
        }
    }
    return line.trimEnd();
}
function tokenizeLines(input) {
    const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const tokens = [];
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (!raw.trim())
            continue;
        const trimmedLeading = raw.replace(/^ +/, '');
        if (trimmedLeading.startsWith('\t')) {
            throw new Error(`YAML parse error at line ${i + 1}: tabs are not allowed for indentation`);
        }
        const indent = raw.length - trimmedLeading.length;
        const cleaned = stripInlineComment(trimmedLeading);
        if (!cleaned.trim())
            continue;
        if (cleaned.trim() === '---' || cleaned.trim() === '...')
            continue;
        tokens.push({ lineNumber: i + 1, indent, text: cleaned.trim() });
    }
    return tokens;
}
function splitTopLevelFlow(inner, delimiter) {
    const items = [];
    let current = '';
    let depthBrace = 0;
    let depthBracket = 0;
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            current += ch;
            continue;
        }
        if (ch === '"' && !inSingle) {
            if (!isEscaped(inner, i))
                inDouble = !inDouble;
            current += ch;
            continue;
        }
        if (!inSingle && !inDouble) {
            if (ch === '{')
                depthBrace++;
            else if (ch === '}')
                depthBrace--;
            else if (ch === '[')
                depthBracket++;
            else if (ch === ']')
                depthBracket--;
            else if (ch === delimiter && depthBrace === 0 && depthBracket === 0) {
                items.push(current.trim());
                current = '';
                continue;
            }
        }
        current += ch;
    }
    if (current.trim())
        items.push(current.trim());
    return items;
}
function unquoteScalar(raw) {
    if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
        return raw.slice(1, -1).replace(/''/g, "'");
    }
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
        return raw
            .slice(1, -1)
            .replace(/\\([nrt"\\])/g, (_match, ch) => ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch);
    }
    return raw;
}
function splitKeyValue(text) {
    let inSingle = false;
    let inDouble = false;
    let braceDepth = 0;
    let bracketDepth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (ch === '"' && !inSingle) {
            if (!isEscaped(text, i))
                inDouble = !inDouble;
            continue;
        }
        if (!inSingle && !inDouble) {
            if (ch === '{')
                braceDepth++;
            else if (ch === '}')
                braceDepth--;
            else if (ch === '[')
                bracketDepth++;
            else if (ch === ']')
                bracketDepth--;
            else if (ch === ':' && braceDepth === 0 && bracketDepth === 0) {
                const next = text[i + 1];
                if (next === undefined || next === ' ') {
                    const key = unquoteScalar(text.slice(0, i).trim());
                    const val = text.slice(i + 1).trim();
                    return [key, val];
                }
            }
        }
    }
    return null;
}
function parseScalar(raw, lineNumber) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'null' || trimmed === '~')
        return null;
    if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
        return unquoteScalar(trimmed);
    }
    if (trimmed === 'true')
        return true;
    if (trimmed === 'false')
        return false;
    if (/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(trimmed))
        return Number(trimmed);
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner)
            return {};
        const obj = {};
        for (const part of splitTopLevelFlow(inner, ',')) {
            const kv = splitKeyValue(part);
            if (!kv)
                throw new Error(`YAML parse error at line ${lineNumber}: invalid inline map entry "${part}"`);
            obj[kv[0]] = parseScalar(kv[1], lineNumber);
        }
        return obj;
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner)
            return [];
        return splitTopLevelFlow(inner, ',').map((item) => parseScalar(item, lineNumber));
    }
    return trimmed;
}
class Cursor {
    constructor(tokens) {
        this.tokens = tokens;
        this.index = 0;
    }
    peek() {
        return this.tokens[this.index];
    }
    next() {
        return this.tokens[this.index++];
    }
}
function parseSequence(cursor, baseIndent) {
    const result = [];
    while (true) {
        const token = cursor.peek();
        if (!token || token.indent < baseIndent)
            break;
        if (token.indent > baseIndent) {
            throw new Error(`YAML parse error at line ${token.lineNumber}: unexpected indentation`);
        }
        if (token.text !== '-' && !token.text.startsWith('- '))
            break;
        cursor.next();
        const rest = token.text === '-' ? '' : token.text.slice(2).trim();
        if (!rest) {
            const child = cursor.peek();
            if (!child || child.indent <= baseIndent) {
                result.push(null);
            }
            else {
                result.push(parseNode(cursor, child.indent));
            }
            continue;
        }
        const kv = splitKeyValue(rest);
        if (kv) {
            const itemMap = {};
            const [key, val] = kv;
            const itemIndent = token.indent + 2;
            if (!val) {
                const child = cursor.peek();
                if (child && child.indent > baseIndent) {
                    itemMap[key] = parseNode(cursor, child.indent);
                }
                else {
                    itemMap[key] = null;
                }
            }
            else {
                itemMap[key] = parseScalar(val, token.lineNumber);
            }
            // Continue reading sibling keys inside the same sequence object item
            const next = cursor.peek();
            if (next && next.indent >= itemIndent && !(next.indent === baseIndent && (next.text === '-' || next.text.startsWith('- ')))) {
                const extra = parseMapping(cursor, next.indent);
                Object.assign(itemMap, extra);
            }
            result.push(itemMap);
        }
        else {
            result.push(parseScalar(rest, token.lineNumber));
        }
    }
    return result;
}
function parseMapping(cursor, baseIndent) {
    const result = {};
    while (true) {
        const token = cursor.peek();
        if (!token || token.indent < baseIndent)
            break;
        if (token.indent > baseIndent) {
            throw new Error(`YAML parse error at line ${token.lineNumber}: unexpected indentation`);
        }
        if (token.text === '-' || token.text.startsWith('- '))
            break;
        const kv = splitKeyValue(token.text);
        if (!kv) {
            throw new Error(`YAML parse error at line ${token.lineNumber}: expected key: value, got "${token.text}"`);
        }
        cursor.next();
        const [key, val] = kv;
        if (!val) {
            const child = cursor.peek();
            if (!child || child.indent < baseIndent) {
                result[key] = null;
            }
            else if (child.indent === baseIndent && (child.text === '-' || child.text.startsWith('- '))) {
                // YAML allows unindented sequence immediately under a key (`items:\n- a`)
                result[key] = parseSequence(cursor, child.indent);
            }
            else if (child.indent > baseIndent) {
                result[key] = parseNode(cursor, child.indent);
            }
            else {
                result[key] = null;
            }
        }
        else {
            result[key] = parseScalar(val, token.lineNumber);
        }
    }
    return result;
}
function parseNode(cursor, expectedIndent) {
    const token = cursor.peek();
    if (!token)
        return null;
    if (token.text === '-' || token.text.startsWith('- ')) {
        return parseSequence(cursor, expectedIndent);
    }
    if (splitKeyValue(token.text)) {
        return parseMapping(cursor, expectedIndent);
    }
    cursor.next();
    return parseScalar(token.text, token.lineNumber);
}
function parseYaml(input) {
    const tokens = tokenizeLines(input);
    if (!tokens.length)
        return {};
    const cursor = new Cursor(tokens);
    const parsed = parseNode(cursor, tokens[0].indent);
    if (parsed === null)
        return {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('YAML root document must be a mapping/object');
    }
    return parsed;
}
//# sourceMappingURL=yamlParser.js.map