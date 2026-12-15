// Загружаем .env до импорта остальных модулей. Значения из .env важнее системных переменных.
import fs from 'node:fs';
import { parseEnv } from 'node:util';
try { Object.assign(process.env, parseEnv(fs.readFileSync('.env', 'utf8'))); } catch {}
