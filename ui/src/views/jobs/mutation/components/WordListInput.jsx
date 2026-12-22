/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect, useRef } from 'react';
import { TagInput } from '@douyinfe/semi-ui-19';

/**
 * A list of words typed one after another, as the job form's blacklist and excluded locations are.
 *
 * Semi's TagInput adds a word on Enter and on nothing else, and an Android keyboard has no Enter for
 * a field that has another one after it in its form: it shows "next" there, which only moves on to
 * that field. So the input asks for an Enter key, and a word still in it when the field is left is
 * added too, for the keyboards that do not listen. That also covers a tap on "Save" with a word half
 * entered, which used to be dropped without a sign.
 *
 * The attribute is set on the element because TagInput does not hand `enterKeyHint` to its input.
 *
 * @param {Object} props Everything TagInput takes.
 * @param {string[]} props.value
 * @param {(words: string[]) => void} props.onChange Receives a new array on every change.
 * @returns {React.ReactElement}
 */
export default function WordListInput({ onChange, ...rest }) {
  const wrapper = useRef(null);

  useEffect(() => {
    wrapper.current?.querySelector('input')?.setAttribute('enterkeyhint', 'enter');
  }, []);

  return (
    <div ref={wrapper}>
      <TagInput {...rest} addOnBlur onChange={(words) => onChange([...words])} />
    </div>
  );
}
