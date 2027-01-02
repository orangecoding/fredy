/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 1000;

/**
 * The page and page size a list query really uses: a non-finite size or one below 1 becomes the
 * default, a size above the maximum is cut to it, and a non-finite page or one below 1 becomes 1.
 * Whatever reports paging back to a caller (page X of Y, "has more") has to use these values, not
 * the raw arguments, or it describes pages the query never returned.
 *
 * @param {{ page?: number, pageSize?: number }} [paging]
 * @returns {{ page: number, pageSize: number }}
 */
export function sanitizePaging({ page, pageSize } = {}) {
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
    pageSize:
      Number.isFinite(pageSize) && pageSize >= 1 ? Math.min(MAX_PAGE_SIZE, Math.floor(pageSize)) : DEFAULT_PAGE_SIZE,
  };
}
