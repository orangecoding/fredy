/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it, vi } from 'vitest';
import fs from 'fs';

// The tests run without a DOM, so the ref is filled by hand and the effect run after the render.
const harness = vi.hoisted(() => ({ ref: { current: null }, effects: [] }));

vi.mock('react', async (original) => ({
  ...(await original()),
  useRef: () => harness.ref,
  useEffect: (effect) => harness.effects.push(effect),
}));
vi.mock('@douyinfe/semi-ui-19', () => ({ TagInput: function TagInput() {} }));

const { default: WordListInput } = await import('../../ui/src/views/jobs/mutation/components/WordListInput.jsx');

/** Issue 573: on Android the blacklist took no words, because its keyboard had no Enter to add them. */
describe('WordListInput', () => {
  it('adds the typed word when the field is left, whatever key or tap left it', () => {
    const tagInput = WordListInput({ value: [] }).props.children;
    expect(tagInput.type.name).toBe('TagInput');
    expect(tagInput.props.addOnBlur).toBe(true);
  });

  it('asks the on-screen keyboard for an Enter key', () => {
    const input = { setAttribute: vi.fn() };
    harness.ref.current = { querySelector: (selector) => (selector === 'input' ? input : null) };
    harness.effects.length = 0;

    WordListInput({ value: [] });
    harness.effects.forEach((effect) => effect());

    expect(input.setAttribute).toHaveBeenCalledWith('enterkeyhint', 'enter');
  });

  it('hands its props on and reports a list of its own', () => {
    const onChange = vi.fn();
    const words = Object.freeze(['Tausch']);
    const { props } = WordListInput({ value: words, placeholder: 'Words', 'aria-label': 'Blacklist', onChange }).props
      .children;
    expect(props).toMatchObject({ value: words, placeholder: 'Words', 'aria-label': 'Blacklist' });

    props.onChange(words);
    expect(onChange).toHaveBeenCalledWith(['Tausch']);
    expect(onChange.mock.calls[0][0]).not.toBe(words);
  });

  it('is what both word lists of the job form use', () => {
    const form = fs.readFileSync(new URL('../../ui/src/views/jobs/mutation/JobMutation.jsx', import.meta.url), 'utf-8');
    expect(form.match(/<WordListInput\b/g)).toHaveLength(2);
    expect(form).not.toMatch(/<TagInput\b/);
  });
});
