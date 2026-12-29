// The tables someone is at just now, as the home page lists them (`GET /tables`, server/index.ts), and whether one an invite link names is there (`GET /tables/<code>`).
import { useState } from 'react';
import { TABLES_PATH } from '../shared/paths';
import type { OpenTables, TableSummary } from '../shared/types';
import { each, useAnswer, whole } from './ask';

/** How often the tables are asked for again while the home page is up, ms. */
const TABLES_MS = 5000;

/** What an answer to "which tables are open?" comes to: null for no good answer. */
export function readTables(status: number, body: unknown): OpenTables | null {
  const v = body as Partial<Record<keyof OpenTables, unknown>> | null;
  if (status !== 200 || !v) return null;
  const tables = each(v.tables, (t): TableSummary | null => {
    const { code, names, seats, watching, round, playing, idle } = (t ?? {}) as Partial<Record<keyof TableSummary, unknown>>;
    const sat = each(names, (name) => (typeof name === 'string' ? name : null));
    return typeof code === 'string' && sat && whole(seats) && whole(watching) && whole(round) && typeof playing === 'boolean' && typeof idle === 'boolean' ? { code, names: sat, seats, watching, round, playing, idle } : null;
  });
  return whole(v.open) && tables ? { open: v.open, tables } : null;
}

/**
 * The open tables, asked for again every while, and at once whenever the list is opened or shut (`open`): null until
 * they are known. With the server out of reach, what was last heard stays as it was.
 */
export function useTables(open: boolean): OpenTables | null {
  const [known, setKnown] = useState<OpenTables | null>(null);
  useAnswer(TABLES_PATH, readTables, (tables) => tables && setKnown(tables), { again: open, every: TABLES_MS });
  return known;
}

/** Whether table `code` is there to join (`GET /tables/<code>`), asked once: `gone` is told only if the server says it is not. Nothing is asked for no code. */
export function useGone(code: string, gone: () => void): void {
  useAnswer(code ? `${TABLES_PATH}/${code}` : null, (status) => status === 404, (missing) => missing && gone());
}
