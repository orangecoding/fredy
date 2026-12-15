/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The pages of both settings areas, in order.
 *
 * One definition for the two places they are named: the tab strip on a wide screen (`SettingsLayout`,
 * `AdminLayout`) and the list a phone shows instead (`SettingsIndex`). Two copies would be two orders
 * and two sets of labels waiting to disagree.
 *
 * Labels are translation keys and icons are names, so the module stays free of React and can be
 * tested on its own. The components resolve both.
 *
 * @typedef {Object} SettingsPage
 * @property {string} path Route of the page.
 * @property {string} labelKey Translation key of its name.
 * @property {string} icon Name of its icon in the phone's list, see `SettingsIndex`.
 * @property {boolean} [demoHidden] Left out in demo mode, see {@link userSettingsPagesFor} and
 *   {@link adminSettingsPagesFor}.
 */

/**
 * Settings that belong to whoever is signed in.
 * @type {ReadonlyArray<Readonly<SettingsPage>>}
 */
export const USER_SETTINGS_PAGES = Object.freeze([
  { path: '/settings/preferences', labelKey: 'settings.tabPreferences', icon: 'preferences' },
  { path: '/settings/travel-time', labelKey: 'settings.tabTravelTime', icon: 'travelTime' },
  { path: '/settings/listings', labelKey: 'settings.tabListingDetails', icon: 'listingDetails' },
  { path: '/settings/application', labelKey: 'settings.tabApplication', icon: 'application' },
  { path: '/settings/notifications', labelKey: 'settings.tabNotifications', icon: 'notifications' },
  { path: '/settings/connections', labelKey: 'settings.tabConnections', icon: 'connections' },
  { path: '/settings/mcp-server', labelKey: 'settings.tabMcpServer', icon: 'mcpServer' },
  { path: '/settings/sign-in', labelKey: 'settings.tabSignIn', icon: 'signIn', demoHidden: true },
]);

/**
 * The settings pages of whoever is signed in. A demo visitor shares one account with everybody
 * else and gets no passkeys, so the Sign-in page is left out for them. The administrator of a demo
 * instance keeps it.
 *
 * @param {{demoMode: boolean, isAdmin: boolean}} who
 * @returns {ReadonlyArray<Readonly<SettingsPage>>}
 */
export function userSettingsPagesFor({ demoMode, isAdmin }) {
  return demoMode && !isAdmin ? USER_SETTINGS_PAGES.filter((page) => !page.demoHidden) : USER_SETTINGS_PAGES;
}

/**
 * Settings that belong to the instance. Administrators only.
 * @type {ReadonlyArray<Readonly<SettingsPage>>}
 */
export const ADMIN_SETTINGS_PAGES = Object.freeze([
  { path: '/admin/system', labelKey: 'admin.tabSystem', icon: 'system' },
  { path: '/admin/execution', labelKey: 'admin.tabExecution', icon: 'execution' },
  { path: '/admin/routing', labelKey: 'admin.tabRouting', icon: 'routing' },
  { path: '/admin/connectivity', labelKey: 'admin.tabConnectivity', icon: 'connectivity' },
  { path: '/admin/users', labelKey: 'admin.tabUsers', icon: 'users' },
  { path: '/admin/backup', labelKey: 'admin.tabBackup', icon: 'backup' },
  { path: '/admin/database', labelKey: 'admin.tabDatabase', icon: 'database', demoHidden: true },
  { path: '/admin/debug', labelKey: 'admin.tabDebug', icon: 'debug' },
]);

/**
 * The administration pages of this instance. In demo mode the database cannot be changed, so its
 * page is left out.
 *
 * @param {{demoMode: boolean}} instance
 * @returns {ReadonlyArray<Readonly<SettingsPage>>}
 */
export function adminSettingsPagesFor({ demoMode }) {
  return demoMode ? ADMIN_SETTINGS_PAGES.filter((page) => !page.demoHidden) : ADMIN_SETTINGS_PAGES;
}
