#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { collapseHourTitleClones } from '../src/utils/dedupeHourClones.ts';

const raw = readFileSync(0, 'utf8');
const snapshot = JSON.parse(raw);
const list = Array.isArray(snapshot) ? snapshot : [];
const { tasks, removedIds } = collapseHourTitleClones(list);
process.stderr.write(`tasks ${list.length} → ${tasks.length}, removed ${removedIds.length}\n`);
process.stdout.write(JSON.stringify(tasks));
