import { writeFileSync } from 'node:fs';

if (process.env.FAKE_BASELINE_FAIL === '1') process.exit(3);
writeFileSync('delivered.txt', `delivered:${process.env.OUTCOME_PROMPT ?? ''}`);
