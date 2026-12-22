// Extract the pure <script id="wwvb-core"> block from public/index.html and evaluate it.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const m = /<script id="wwvb-core">([\s\S]*?)<\/script>/.exec(html);
if (!m) throw new Error('wwvb-core script block not found');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(m[1], sandbox);
export const core = sandbox.WWVB_CORE;
