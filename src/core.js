import '../vendor/fieldwork-core.js';

const core = globalThis.Fieldwork;
if (!core) throw new Error('Fieldwork core failed to load.');

export default core;
