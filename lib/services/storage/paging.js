/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 1000;

/**
 * The page and page size a list query really uses: a non-finite or non-positive size becomes the
 * default, a size above the maximum is cut to it, and a non-finite or non-positive page becomes 1.
 * Whatever reports paging back to a caller (page X of Y, "has more") has to use these values, not
 * the raw arguments, or it describes pages the query never returned.
 *
 * @param {{ page?: number, pageSize?: number }} [paging]
 * @returns {{ page: number, pageSize: number }}
 */
export function sanitizePaging({ page, pageSize } = {}) {
  return {
    page: Number.isFinite(page) && page > 0 ? Math.floor(page) : 1,
    pageSize:
      Number.isFinite(pageSize) && pageSize > 0 ? Math.min(MAX_PAGE_SIZE, Math.floor(pageSize)) : DEFAULT_PAGE_SIZE,
  };
}
