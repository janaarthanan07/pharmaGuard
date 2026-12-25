'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * The frontend demo data remains the single source of truth. This controlled,
 * local file is evaluated in an isolated VM and then strictly validated before
 * it is ever returned from an API endpoint.
 */
const sourcePath = path.resolve(__dirname, '../../../front end/data.js');

function loadDrugs() {
  let source;
  try {
    source = fs.readFileSync(sourcePath, 'utf8');
  } catch (error) {
    throw new Error(`Unable to load drug dataset at ${sourcePath}: ${error.message}`);
  }

  const sandbox = Object.create(null);
  vm.createContext(sandbox);
  try {
    new vm.Script(`${source}\n;globalThis.__drugs = database;`, {
      filename: sourcePath,
      timeout: 1000
    }).runInContext(sandbox, { timeout: 1000 });
  } catch (error) {
    throw new Error(`The drug dataset could not be parsed: ${error.message}`);
  }

  if (!Array.isArray(sandbox.__drugs)) {
    throw new Error('The drug dataset must define an array named database.');
  }

  const ids = new Set();
  return sandbox.__drugs.map((drug, index) => {
    if (!drug || typeof drug.id !== 'string' || !drug.id.trim() || typeof drug.name !== 'string') {
      throw new Error(`Invalid drug record at index ${index}.`);
    }
    if (ids.has(drug.id)) throw new Error(`Duplicate drug id: ${drug.id}`);
    ids.add(drug.id);

    return Object.freeze({
      id: drug.id,
      name: drug.name,
      class: typeof drug.class === 'string' ? drug.class : 'Unclassified',
      targets: Array.isArray(drug.targets) ? [...drug.targets] : [],
      enzymes: Array.isArray(drug.enzymes)
        ? drug.enzymes
            .filter((enzyme) => enzyme && typeof enzyme.name === 'string' && typeof enzyme.role === 'string')
            .map((enzyme) => ({ name: enzyme.name, role: enzyme.role }))
        : [],
      pathways: Array.isArray(drug.pathways) ? [...drug.pathways] : []
    });
  });
}

const drugs = Object.freeze(loadDrugs());
const drugsById = new Map(drugs.map((drug) => [drug.id, drug]));

module.exports = { drugs, drugsById };
