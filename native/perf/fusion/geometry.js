// SPDX-License-Identifier: GPL-3.0-only
// Load the actual patcher modules without starting the daemon or writing plans.
'use strict';
var assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
var woc = path.resolve(process.argv[2], 'native/waze-on-cluster');
var conf = fs.readFileSync(path.join(woc, 'waze-on-cluster.conf'), 'utf8');
var virtual = Object.create(fs);
virtual.existsSync = function (file) { return /\/waze-on-cluster\.conf$/.test(file); };
virtual.readFileSync = function (file) {
    assert(virtual.existsSync(file));
    return conf;
};
function load(file, expose) {
    var full = path.join(woc, 'patch', file);
    var mod = new Module(full, module);
    mod.filename = full;
    mod.paths = Module._nodeModulePaths(path.dirname(full));
    mod.require = function (name) {
        return name === 'fs' ? virtual : Module.prototype.require.call(mod, name);
    };
    mod._compile(fs.readFileSync(full, 'utf8') + '\nmodule.exports.test = {' + expose + '};', full);
    return mod.exports;
}
var planner = load('patchd.js', 'planArgs,cockpitMigrateKeepArgs').test;
var carplay = load('carplay_patch.js', 'layoutsLine');
var fixed = ['--panel', 'high', '--res', '1632x720', '--safe', '560x500+536+110'];
assert.deepStrictEqual(planner.planArgs('high', 'avb'), fixed);
assert.deepStrictEqual(planner.planArgs('high', 'udp').slice(0, 6), fixed);
assert.deepStrictEqual(planner.planArgs('mid', 'avb'), ['--panel', 'mid']);
var migrate = planner.cockpitMigrateKeepArgs;
assert.deepStrictEqual(migrate(fixed), fixed);
['840x570+396+40', '690x490+380+110', '504x368+286+72', '8x368+534+72', '12x552+801+108'].forEach(function (old) {
    assert.deepStrictEqual(migrate(['--panel', 'high', '--res', '1088x480', '--safe', old]), fixed);
});
var g = carplay.resFor('high', fixed[3], fixed[5], true);
assert.deepStrictEqual(g, {w:1632,h:720,mmw:207,mmh:92,safew:560,safeh:500,safex:536,safey:110});
assert.strictEqual(carplay.test.layoutsLine(g).why, 'fixed source');
assert(carplay.test.layoutsLine(null).why);
assert.strictEqual(carplay.resFor('high', 'stock', undefined, true), null);
conf = 'tex_size = 1088x480';
assert.deepStrictEqual(planner.planArgs('high', 'avb'), ['--panel', 'high']);
console.log('PASS', process.version, JSON.stringify(g));
