/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  containsCi,
  isJsonArray,
  jsonArrayAgg,
  jsonArrayElements,
  jsonArrayHas,
  jsonArrayValues,
  jsonObjectField,
  jsonText,
  stringAgg,
} from '../../lib/services/storage/sqlDialect.js';
import { createTestDb, forEachDialect } from '../helpers/testDb.js';

/**
 * Every helper writes the SQLite and the PostgreSQL spelling of one thing. The same rows go through
 * both databases and must come back the same; the expected values are written once.
 */
forEachDialect((dialect) => {
  describe(`SQL helpers on ${dialect}`, () => {
    let db;

    beforeEach(async () => {
      // Migrated: on PostgreSQL the baseline brings the functions some helpers call.
      db = await createTestDb({ dialect });
      await db.execute('CREATE TABLE t (id INTEGER PRIMARY KEY, arr TEXT, obj TEXT, name TEXT)');
      await db.execute(`INSERT INTO t (id, arr, obj, name) VALUES
        (1, '["alice","bob"]', '{"status":"applied","meta":{"generation":"g2"}}', 'Bilk'),
        (2, '[]', '{"status":"viewed"}', 'unterbilk'),
        (3, NULL, NULL, 'BILK')`);
      // Kept apart: the JSON functions refuse these on both databases, only isJsonArray looks at them.
      await db.execute('CREATE TABLE odd (id INTEGER PRIMARY KEY, value TEXT)');
      await db.execute(`INSERT INTO odd (id, value) VALUES
        (1, '[1, "two"]'), (2, '{"not":"an array"}'), (3, 'not json'), (4, NULL), (5, '')`);
    });

    it('finds a value in a JSON array', async () => {
      const rows = await db.query(`SELECT id FROM t WHERE ${jsonArrayHas(dialect, 't.arr', '@who')} ORDER BY id`, {
        who: 'bob',
      });
      expect(rows).toEqual([{ id: 1 }]);
    });

    it('lists the values of a JSON array as rows', async () => {
      const rows = await db.query(
        `SELECT t.id, member.value AS value FROM t, ${jsonArrayValues(dialect, 't.arr', 'member')}
          ORDER BY t.id, member.value`,
      );
      expect(rows).toEqual([
        { id: 1, value: 'alice' },
        { id: 1, value: 'bob' },
      ]);
    });

    it('lists the values of a JSON array passed as a parameter', async () => {
      const rows = await db.query(
        `SELECT name FROM t WHERE name IN (SELECT p.value FROM ${jsonArrayValues(dialect, '@names', 'p')}) ORDER BY id`,
        { names: JSON.stringify(['Bilk', 'BILK', 'nobody']) },
      );
      expect(rows).toEqual([{ name: 'Bilk' }, { name: 'BILK' }]);
    });

    it('reads a text value out of a JSON object, nested ones too', async () => {
      const rows = await db.query(
        `SELECT id, ${jsonText(dialect, 't.obj', ['status'])} AS status,
                ${jsonText(dialect, 't.obj', ['meta', 'generation'])} AS generation
           FROM t ORDER BY id`,
      );
      expect(rows).toEqual([
        { id: 1, status: 'applied', generation: 'g2' },
        { id: 2, status: 'viewed', generation: null },
        { id: 3, status: null, generation: null },
      ]);
    });

    it('refuses a path it cannot write safely', () => {
      expect(() => jsonText(dialect, 't.obj', ["a'); DROP TABLE t; --"])).toThrow();
    });

    it('builds a JSON array, an empty one from no rows', async () => {
      const all = await db.get(
        `SELECT ${jsonArrayAgg(dialect, 'name')} AS names FROM (SELECT name FROM t WHERE id < 3 ORDER BY id) s`,
      );
      const none = await db.get(`SELECT ${jsonArrayAgg(dialect, 'name')} AS names FROM t WHERE id > 100`);
      expect(JSON.parse(all.names)).toEqual(['Bilk', 'unterbilk']);
      expect(none.names).toBe('[]');
    });

    it('finds a text whatever its case, umlauts included, and takes wildcards literally', async () => {
      await db.execute(`INSERT INTO t (id, name) VALUES
        (4, 'Köln-Sülz'), (5, 'ÄRZTEHAUS Praxis'), (6, '100% Altbau'), (7, NULL), (8, 'Ko\u0308ln-Su\u0308lz')`);
      const find = async (text) =>
        (await db.query(`SELECT id FROM t WHERE ${containsCi(dialect, 'name', '@text')} ORDER BY id`, { text })).map(
          (row) => row.id,
        );

      expect(await find('bilk')).toEqual([1, 2, 3]);
      expect(await find('KÖLN')).toEqual([4, 8]);
      expect(await find('köln')).toEqual([4, 8]);
      expect(await find('Ko\u0308ln')).toEqual([4, 8]);
      expect(await find('ärztehaus')).toEqual([5]);
      expect(await find('100%')).toEqual([6]);
      expect(await find('_')).toEqual([]);
    });

    it('tells a JSON array from anything else', async () => {
      const rows = await db.query(
        `SELECT id, CASE WHEN ${isJsonArray(dialect, 'odd.value')} THEN 1 ELSE 0 END AS is_array FROM odd ORDER BY id`,
      );
      expect(rows).toEqual([
        { id: 1, is_array: 1 },
        { id: 2, is_array: 0 },
        { id: 3, is_array: 0 },
        { id: 4, is_array: 0 },
        { id: 5, is_array: 0 },
      ]);
    });

    it('reads a field of the objects in a JSON array, and skips everything else', async () => {
      await db.execute(`INSERT INTO odd (id, value) VALUES
        (6, '[{"ref":"c1"},"c2",{"other":1},{"ref":"c3"},[1],7]'), (7, '[{"ref":"c1"}]')`);
      const field = jsonObjectField(dialect, 'e', 'ref');
      const rows = await db.query(
        `SELECT odd.id, ${field} AS ref FROM odd, ${jsonArrayElements(dialect, 'odd.value', 'e')}
          WHERE ${field} IS NOT NULL ORDER BY odd.id, ref`,
      );
      expect(rows).toEqual([
        { id: 6, ref: 'c1' },
        { id: 6, ref: 'c3' },
        { id: 7, ref: 'c1' },
      ]);
    });

    it('refuses an object field it cannot write safely', () => {
      expect(() => jsonObjectField(dialect, 'e', "x') OR 1=1 --")).toThrow();
    });

    it('joins the texts of a group with a separator', async () => {
      const row = await db.get(`SELECT ${stringAgg(dialect, 'name', '|')} AS names FROM t WHERE id < 3`);
      expect(row.names.split('|').sort()).toEqual(['Bilk', 'unterbilk']);
      expect(() => stringAgg(dialect, 'name', "'")).toThrow();
    });
  });

  describe(`the place filter on ${dialect}`, () => {
    let db;

    beforeEach(async () => {
      db = await createTestDb({ dialect });
    });

    const hasPlace = async (address, place) =>
      (await db.get('SELECT fredy_address_has_place(@address, @place) AS hit', { address, place })).hit;

    it.each([
      ['Bilker Allee 5, Bilk', 'Bilk', 1],
      ['Unterbilk, Düsseldorf', 'Bilk', 0],
      ['Bilk2', 'Bilk', 0],
      ['Köln-Ehrenfeld', 'köln', 1],
      ['KÖLN', 'köln', 1],
      ['Köln-Deutz', 'Köln', 1],
      ['Hamburg St. Georg', 'St. Georg', 1],
      ['Hamburg StX Georg', 'St. Georg', 0],
      ['Düsseldorf', '  Düsseldorf  ', 1],
      ['no address found', 'address', 0],
      ['  No Address Found ', 'no', 0],
      [null, 'Bilk', 0],
      ['Bilk', null, 0],
      ['Bilk', '', 0],
    ])('%j has the place %j: %i', async (address, place, expected) => {
      expect(await hasPlace(address, place)).toBe(expected);
    });
  });

  describe(`listing values on ${dialect}`, () => {
    it('keeps fractional rooms, size and price', async () => {
      const db = await createTestDb({ dialect });
      await db.execute(`INSERT INTO users (id, username, password) VALUES ('u1', 'u1', 'x')`);
      await db.execute(`INSERT INTO jobs (id, user_id) VALUES ('j1', 'u1')`);
      await db.execute(
        `INSERT INTO listings (id, job_id, hash, rooms, size, price, previous_price) VALUES ('l1', 'j1', 'h1', 2.5, 65.5, 1234.5, 999.9)`,
      );
      await db.execute(
        `INSERT INTO listing_price_history (id, listing_id, price, observed_at) VALUES ('p1', 'l1', 1234.5, 1)`,
      );

      expect(await db.get(`SELECT rooms, size, price, previous_price FROM listings WHERE id = 'l1'`)).toEqual({
        rooms: 2.5,
        size: 65.5,
        price: 1234.5,
        previous_price: 999.9,
      });
      expect(await db.get(`SELECT price FROM listing_price_history WHERE id = 'p1'`)).toEqual({ price: 1234.5 });
    });
  });
});
