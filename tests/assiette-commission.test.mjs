// Règle de commission (2026-11-30) : taux variable × revenus nets des nuitées (frais Airbnb déduits), ménage exclu ;
// ménage payé par les voyageurs, frais Airbnb sur le ménage déduits du revenu ménage d'Émeraude, jamais du revenu propriétaire ; aucune TVA ajoutée.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { computeFinancials } from '../engine/core.js';
import { buildRange } from '../engine/uncertainty.js';
import { estimate } from '../engine/index.js';
import { validateSchema } from '../scripts/lib/schema.mjs';
import { ROOT, J, ctx, baseRaw } from './helpers.mjs';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CFG = J('config/config.json');
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const GENERATED = ['embed/estimateur-v2.html', 'deploy/estimateur-v2/estimateur-v2-validation.html', 'dist/preview.html', 'dist/estimateur-artifact.html', 'reports/preview-artifact.html'];
const NIGHTS = { nightsRevenue: 1000, nightsBooked: 10, monthsCount: 1 };

test('C1. Exemple chiffré : 1 000 € de nuits, 100 € de ménage, taux de 18 %', () => {
  const f = computeFinancials(NIGHTS, { cleaningFee: 50, commissionPct: 18 }, 5, CFG);
  close(f.airbnb.onNights, 155);
  close(f.airbnb.onCleaning, 15.5);
  close(f.nightsNetOfHostFee, 845);
  close(f.cleaningNetOfHostFee, 84.5);
  close(f.commission.base, 845);
  close(f.commission.amount, 152.1);
  close(f.ownerIncome, 692.9);
  close(f.emeraude.cleaningNet, 84.5);
  close(f.ownerIncome + f.commission.amount + f.emeraude.cleaningNet, f.netPayout);
  const sansMenage = computeFinancials(NIGHTS, { cleaningFee: 0, commissionPct: 18 }, 5, CFG);
  close(f.ownerIncome, sansMenage.ownerIncome);
  close(f.commission.amount, sansMenage.commission.amount);
});

test('C2. Le taux est celui saisi, sans plancher ni valeur imposée ; un champ vide est refusé', () => {
  for (const pct of [0, 12.5, 15, 17.5, 20, 25, 50]) {
    const f = computeFinancials(NIGHTS, { cleaningFee: 50, commissionPct: pct }, 5, CFG);
    close(f.commission.rate, pct / 100);
    close(f.commission.amount, 845 * pct / 100);
  }
  const autre = structuredClone(CFG);
  autre.defaults.commissionPct = 33;
  close(estimate(baseRaw({ commissionPct: '15' }), ctx({ config: autre })).scenarios.realiste.commission.rate, 0.15);
  for (const v of ['', undefined, 'abc']) assert.equal(estimate(baseRaw({ commissionPct: v }), ctx()).ok, false);
  assert.equal(CFG.commission.defaultRate, undefined);
});

test('C3. L\'ancienne répartition du ménage ne peut plus être réactivée', () => {
  const ancienne = structuredClone(CFG);
  ancienne.fees.cleaningFeeShareBearer = 'owner';
  ancienne.commission.base = 'payout_net_of_host_fee';
  const f = computeFinancials(NIGHTS, { cleaningFee: 50, commissionPct: 18 }, 5, ancienne);
  close(f.ownerIncome, 692.9);
  close(f.emeraude.cleaningNet, 84.5);
  assert.ok(validateSchema(ancienne, J('schemas/config.schema.json')).length > 0);
  assert.deepEqual(validateSchema(CFG, J('schemas/config.schema.json')), []);
  assert.equal(CFG.commission.base, 'nights_net_of_host_fee_excl_cleaning');
  assert.equal(CFG.fees.cleaningFeeShareBearer, 'emeraude_net_of_host_fee');
  assert.equal(CFG.fees.vat, undefined);
});

test('C4. Fourchette ordonnée même négative ; un ménage élevé ne réduit plus le revenu propriétaire', () => {
  const r = buildRange(-1000, 10, 100);
  assert.ok(r.low < r.central && r.central < r.high);
  const s = estimate(baseRaw({ commissionPct: '50', cleaningFee: '500', avgStay: '1' }), ctx()).summary.owner;
  const s0 = estimate(baseRaw({ commissionPct: '50', cleaningFee: '0', avgStay: '1' }), ctx()).summary.owner;
  assert.ok(s.central > 0 && s.low <= s.central && s.central <= s.high);
  assert.deepEqual(s, s0);
});

test('C5. dist/config.json, lu en ligne par la préversion, reprend exactement la configuration source', () => {
  const b = J('dist/config.json');
  assert.deepEqual(b.config, CFG);
  assert.deepEqual(b.communes, J('config/communes.json'));
  assert.deepEqual(b.sources, J('config/sources.json'));
});

test('C6. Une configuration en ligne ou en cache aux anciennes règles est refusée', () => {
  const src = /function validBundle\(b\)\{.*\}/.exec(read('embed/template.html'))[0];
  const sandbox = {};
  vm.runInNewContext(`${src};this.validBundle=validBundle;`, sandbox);
  const bundle = (config) => ({ schemaVersion: 1, config, communes: {}, sources: {} });
  assert.equal(sandbox.validBundle(bundle(CFG)), true);
  const ancienne = structuredClone(CFG);
  for (const base of ['nights_net_of_host_fee', 'payout_net_of_host_fee']) {
    ancienne.commission.base = base;
    assert.equal(sandbox.validBundle(bundle(ancienne)), false, base);
  }
});

test('C7. Pages générées : plus aucune référence à l\'ancienne TVA ni à l\'ancienne règle', () => {
  const interdit = /fees\.vat|vatLabel|vatHint|vatMetric|vatAmount|vatEnabled|vatOn|\$\('vat'\)|id="vat"|"vat":|15,5 % HT|nights_net_of_host_fee(?!_excl_cleaning)|payout_net_of_host_fee|nights_gross|"cleaningFeeShareBearer":"(emeraude|owner)"|charge d.Émeraude|charge propriétaire|à la charge du propriétaire|[Mm]énage brut|nuits \+ ménage|ménage nets|facturé au propriétaire par Émeraude|réduisent le revenu propriétaire|Revenu net après Airbnb|defaultRate/;
  for (const f of [...GENERATED, 'dist/config.json', 'embed/template.html', 'engine/core.js', 'engine/inputs.js', 'engine/index.js', 'scripts/build-artifact.mjs']) {
    assert.equal(interdit.exec(read(f))?.[0], undefined, f);
    assert.equal(/\bTVA\b/.exec(read(f).split(CFG.texts.disclaimer).join('').split(JSON.stringify(CFG.texts.disclaimer).slice(1, -1)).join(''))?.[0], undefined, f); // seule mention admise : l'avertissement validé
  }
});

test('C8. Chaque élément appelé par la page existe', () => {
  for (const f of GENERATED) {
    const h = read(f);
    const script = [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
    const ids = new Set([...h.matchAll(/\bid=\\?["']([\w-]+)\\?["']/g)].map((m) => m[1]));
    const previewOnly = new Set(['legacyCmp', 'simSelect', 'dateInput']); // appels protégés par IS_PREVIEW
    const missing = [...new Set([...script.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]))].filter((id) => !ids.has(id) && !previewOnly.has(id));
    assert.deepEqual(missing, [], f);
  }
});

test('C9. Interface, rapport imprimable, e-mail et pages générées énoncent les mêmes règles', () => {
  const t = read('embed/template.html');
  const section = (debut, fin) => { const a = t.indexOf(debut); assert.ok(a >= 0, debut); const b = t.indexOf(fin, a); assert.ok(b > a, fin); return t.slice(a, b); };
  const interfaceBloc = section('<div class="quick">', '<div class="metric wide">');
  const attendu = {
    interface: [interfaceBloc, ['Ménages payés par les voyageurs', 'Frais Airbnb sur le ménage (15,5 %)', 'Revenu net ménage revenant à Émeraude Conciergerie', 'Base de commission (nuitées nettes, ménage exclu)']],
    methode: [section('function methodHtml', 'function presentBoxes'), ['Ménages payés par les voyageurs', 'Frais Airbnb sur le ménage (15,5 %), déduits du revenu ménage d’Émeraude', 'Revenu net ménage revenant à Émeraude Conciergerie (revenu distinct)', 'Base de commission : nuitées nettes uniquement (ménage exclu)']],
    rapport: [section('function presentBoxes', 'return b;'), ['Ménages payés par les voyageurs', 'Frais Airbnb sur le ménage (15,5 %)', 'Revenu net ménage revenant à Émeraude Conciergerie', 'Base de commission (nuitées nettes, ménage exclu)', 'taux indicatif']],
    piedDeRapport: [section("$('pFoot').textContent", '\n'), ["Les frais de ménage sont réglés par les voyageurs. Après déduction des frais de service Airbnb (15,5 %), le montant restant revient à Émeraude Conciergerie. Aucun frais de ménage ni frais Airbnb associé au ménage n\\'est facturé au propriétaire.", "Le ménage n\\'entre pas dans la base de calcul de la commission", 'négocié avec chaque propriétaire']],
    email: [section('function buildEmail', 'Bien cordialement'), ['Base de commission (nuitées nettes des frais Airbnb, ménage exclu)', 'Ménages payés par les voyageurs', 'frais Airbnb sur le ménage (15,5 %)', 'revenu net ménage revenant à Émeraude Conciergerie', 'n’est pas facturé au propriétaire et n’entre pas dans la base de commission', 'taux indicatif', 'négocié pour chaque propriétaire']]
  };
  for (const [nom, [texte, phrases]] of Object.entries(attendu)) for (const x of phrases) assert.ok(texte.includes(x), `${nom} : ${x}`);
  assert.ok(t.includes('Valeur indicative modifiable : le taux est négocié avec chaque propriétaire'));
  // L'artifact précise la période réelle des montants (pas de libellé « / an ») : mêmes règles, sans copie mot à mot du bloc.
  for (const f of GENERATED.filter((x) => x !== 'dist/estimateur-artifact.html')) assert.ok(read(f).includes(interfaceBloc), f);
  const artifact = read('dist/estimateur-artifact.html');
  for (const x of attendu.interface[1]) assert.ok(artifact.includes(x), `artifact : ${x}`);
});

test('C10. TVA : aucune TVA calculée dans la simulation et avertissement sans ambiguïté', () => {
  const f = computeFinancials(NIGHTS, { cleaningFee: 50, commissionPct: 20 }, 5, CFG);
  close(f.airbnb.onNights + f.airbnb.onCleaning, 1100 * 0.155);
  close(f.commission.amount, 1000 * 0.845 * 0.2);
  close(f.ownerIncome + f.commission.amount + f.emeraude.cleaningNet + f.airbnb.onNights + f.airbnb.onCleaning, 1100);
  const t = CFG.texts.disclaimer;
  assert.ok(!t.includes('TVA incluse le cas échéant'));
  assert.ok(t.includes("Le taux de 15,5 % correspond aux frais de service Airbnb, à titre indicatif et TVA comprise lorsqu'elle est applicable. Aucune TVA supplémentaire n'est ajoutée à ce taux."));
  assert.ok(t.includes("Pour les besoins de cette simulation, les revenus issus de la location meublée classique (LMNP/LMP) sont considérés comme exonérés de TVA. La commission de conciergerie est calculée selon le taux convenu avec le propriétaire, sans ajout automatique de TVA. Le traitement fiscal réel dépend de la situation de chaque partie."));
});

test('C11. L\'avertissement garde ses paragraphes à l\'écran et à l\'impression', () => {
  assert.ok(CFG.texts.disclaimer.includes('\n\n'));
  for (const f of ['embed/template.html', ...GENERATED]) assert.ok(read(f).includes('#emeraude-estimateur #note,#emeraude-estimateur .present-foot{white-space:pre-line}'), f);
});
