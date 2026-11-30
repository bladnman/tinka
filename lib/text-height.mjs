// Pure-JS initial height estimation for auto-height Canvas Text blocks.
// Mirrors public/deco-format.js block/inline parsing and public/whiteboard.css typography.

const SIZE_PRESETS = { small: 18, medium: 21, large: 36 };
const CHAR_FACTORS = { serif: 0.53, sans: 0.52, mono: 0.62 };
const HEADING_SCALES = [0, 1.65, 1.38, 1.18, 1, 1, 1];
const LIST_PATTERN = /^(\s*(?:[-*]|\d+[.)]) )(.*)$/;
const TASK_PATTERN = /^\[([ xX])\](?: (.*))?$/;
const HEADING_PATTERN = /^(#{1,6}) (.*)$/;
const INLINE_PATTERN = /`[^`\n]+`|\*\*(?=\S)[^\n]*?\S\*\*|\*(?=[^\s*])[^*\n]*?[^\s*]\*|\*[^\s*]\*|~~[^\s~](?:[^~\n]*?[^\s~])?~~/;

function stripInlineSyntax(text) {
  let out = '';
  let rest = text;
  while (rest) {
    const match = INLINE_PATTERN.exec(rest);
    if (!match) {
      out += rest;
      break;
    }
    if (match.index) out += rest.slice(0, match.index);
    const token = match[0];
    if (token[0] === '`') out += token.slice(1, -1);
    else if (token.startsWith('**') || token.startsWith('~~')) out += stripInlineSyntax(token.slice(2, -2));
    else out += stripInlineSyntax(token.slice(1, -1));
    rest = rest.slice(match.index + token.length);
  }
  return out;
}

function isWideCodePoint(codePoint) {
  return codePoint >= 0x2e80 && codePoint <= 0x9fff
    || codePoint >= 0xf900 && codePoint <= 0xfaff
    || codePoint >= 0x1f000 && codePoint <= 0x1faff;
}

function tokenWidth(token, pxSize, charFactor, bold) {
  const narrow = pxSize * charFactor * (bold ? 1.07 : 1);
  const wide = pxSize * (bold ? 1.08 : 1.02);
  let total = 0;
  for (const ch of token) {
    total += isWideCodePoint(ch.codePointAt(0)) ? wide : narrow;
  }
  return total;
}

function wrapLineCount(rawText, availableWidth, pxSize, charFactor, bold) {
  const plain = stripInlineSyntax(rawText);
  if (!plain) return 1;
  const tokens = plain.match(/\S+|\s+/g);
  if (!tokens) return 1;
  const width = Math.max(24, availableWidth);
  let lines = 1;
  let current = 0;
  for (const token of tokens) {
    const w = tokenWidth(token, pxSize, charFactor, bold);
    if (/^\s+$/.test(token)) {
      current = current + w <= width ? current + w : width;
      continue;
    }
    if (current > 0 && current + w <= width) {
      current += w;
    } else {
      if (current > 0) {
        lines += 1;
        current = 0;
      }
      if (w <= width) {
        current = w;
      } else {
        const extra = Math.ceil(w / width) - 1;
        lines += extra;
        current = w - extra * width;
      }
    }
  }
  return lines;
}

function resolveFontSize(textSize) {
  if (Number.isInteger(textSize) && textSize >= 10 && textSize <= 144) return textSize;
  return SIZE_PRESETS[textSize ?? 'medium'] ?? SIZE_PRESETS.medium;
}

function resolvePadding(textPadding) {
  if (Number.isInteger(textPadding) && textPadding >= 0 && textPadding <= 64) {
    return { h: textPadding * 2, v: textPadding * 2 };
  }
  // Default CSS rule: padding: 10px 12px
  return { h: 24, v: 20 };
}

/**
 * Estimate initial logical height for an auto-height Canvas Text block from its Markdown text and styling.
 * Applies a generous safety margin so content is readable before browser DOM measurement runs.
 */
export function estimateTextHeight({ text = '', width = 360, textSize, textPadding, textFace, textBorder } = {}) {
  const fontSize = resolveFontSize(textSize);
  const padding = resolvePadding(textPadding);
  const border = textBorder ? 2 : 0;
  const charFactor = CHAR_FACTORS[textFace] ?? CHAR_FACTORS.serif;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 360;
  const contentWidth = Math.max(36, safeWidth - padding.h - border);
  const lines = String(text ?? '').split(/\r\n?|\n/);

  let totalHeight = 0;
  let prevHeadingMarginBottom = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const listMatch = LIST_PATTERN.exec(line);
    if (listMatch) {
      const taskMatch = TASK_PATTERN.exec(listMatch[2]);
      const isOrdered = /^\d/.test(listMatch[1].trimStart());
      const indent = fontSize * (taskMatch ? 2.75 : isOrdered ? 1.85 : 1.45);
      const body = taskMatch ? (taskMatch[2] ?? '') : listMatch[2];
      const wrapped = wrapLineCount(body, contentWidth - indent, fontSize, charFactor, false);
      totalHeight += wrapped * fontSize * 1.42 + fontSize * 0.26;
      prevHeadingMarginBottom = 0;
      continue;
    }

    const headingMatch = HEADING_PATTERN.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingSize = fontSize * HEADING_SCALES[level];
      const marginTop = index > 0 ? Math.max(0, headingSize * 0.35 - prevHeadingMarginBottom) : 0;
      const marginBottom = headingSize * 0.23;
      const wrapped = wrapLineCount(headingMatch[2], contentWidth, headingSize, charFactor, true);
      totalHeight += marginTop + wrapped * headingSize * 1.15 + marginBottom;
      prevHeadingMarginBottom = marginBottom;
      continue;
    }

    const taskMatch = TASK_PATTERN.exec(line);
    const body = taskMatch ? (taskMatch[2] ?? '') : line;
    const taskLead = taskMatch ? fontSize * 1.35 : 0;
    const wrapped = wrapLineCount(body, contentWidth - taskLead, fontSize, charFactor, false);
    totalHeight += wrapped * fontSize * 1.42;
    prevHeadingMarginBottom = 0;
  }

  const raw = totalHeight + padding.v + border;
  const padded = Math.ceil(raw * 1.1 + 6);
  const minimum = textSize === undefined && textPadding === undefined ? 48 : 24;
  return Math.max(minimum, Math.min(100000, padded));
}
