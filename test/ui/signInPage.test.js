/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const page = fs.readFileSync(path.join(root, 'ui/src/views/settings/pages/SignInPage.jsx'), 'utf-8');

// Every status the server answers with (on opening the page, after creating, locking or removing)
// is passed on to the password manager, so a removed passkey stops being offered.
describe('the Sign-in page and the password manager', () => {
  it('tells it which passkey still counts whenever the status changes', () => {
    expect(page).toMatch(/useEffect\(\(\) => \{\s*if \(status\) tellPasswordManager\(status\);\s*\}, \[status\]\);/);
  });
});

// In demo mode every visitor shares one account, and /api/user/passkey refuses non-admins there.
// Asking anyway answered every demo visitor with an error toast.
describe('the Sign-in page in demo mode', () => {
  it('knows when the passkey routes refuse this user, the way the notifications page does', () => {
    expect(page).toMatch(/const demoMode = useSelector\(\(state\) => state\.generalSettings\.settings\.demoMode\);/);
    expect(page).toMatch(/const demoLocked = demoMode && currentUser\?\.isAdmin !== true;/);
  });

  it('does not ask for the passkey status then', () => {
    expect(page).toMatch(/useEffect\(\(\) => \{\s*if \(demoLocked\) return;\s*getPasskeyStatus\(\)/);
  });

  // The settings column does not list the page for them, so only a typed or bookmarked address
  // gets here.
  it('sends a demo visitor to the first settings page instead of showing anything', () => {
    expect(page).toMatch(/if \(demoLocked\) \{\s*return <Navigate to="\/settings\/preferences" replace \/>;\s*\}/);
  });
});
