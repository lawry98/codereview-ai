import { describe, expect, it } from 'vitest';

import { findingMarkdown } from '@/components/source/finding-markdown';

describe('findingMarkdown', () => {
  it('is the suggestion with the code in a fence, below the title when there is one', () => {
    const finding = { suggestion: 'Verify it.', fixedCode: 'verify(token);' };
    const text = 'Verify it.\n\n```\nverify(token);\n```';
    expect(findingMarkdown(finding)).toBe(text);
    expect(findingMarkdown({ ...finding, title: 'Tokens are not checked' })).toBe(`**Tokens are not checked**\n\n${text}`);
    expect(findingMarkdown({ title: 'No limit', suggestion: 'Add one.', fixedCode: null })).toBe('**No limit**\n\nAdd one.');
  });

  it('shows a title as it is written, and lets no code out of its fence', () => {
    const title = '`__proto__` and [a](b) are *not* <b>filtered</b>';
    expect(findingMarkdown({ title, suggestion: 's', fixedCode: null })).toBe(
      '**\\`\\_\\_proto\\_\\_\\` and \\[a\\](b) are \\*not\\* \\<b>filtered\\</b>**\n\ns',
    );
    expect(findingMarkdown({ suggestion: 's', fixedCode: 'a\n```\nb' })).toBe('s\n\n````\na\n```\nb\n````');
  });
});
