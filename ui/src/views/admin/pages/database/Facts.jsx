/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import React from 'react';

/**
 * Label and value pairs, side by side on a wide screen and stacked on a phone.
 *
 * @param {{rows: Array<[string, React.ReactNode] | null | false>}} props - Empty entries are left out.
 * @returns {React.ReactElement}
 */
export default function Facts({ rows }) {
  return (
    <dl className="databasePage__facts">
      {rows.filter(Boolean).map(([label, value]) => (
        <div key={label} className="databasePage__fact">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
