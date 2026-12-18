import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mayHoldReferencePicture, withoutReferencePicture } from '../../lib/referencePicture.js';
import { readRootFile } from '../../lib/bundleZip.js';
import { zip, file } from '../helpers/zip.mjs';
const { readZip } = await import('../../routes/github.routes.js');

const names = (b) => readZip(b).map((f) => f.path);
const withPicture = (html, extra = []) => zip([file('index.html', html), file('reference.png', 'PICTURE', { deflate: false }), file('js/app.js', 'let a = 1;'), ...extra]);

test('a leftover picture is left out and every other file survives intact', () => {
    const b = withPicture('<html><!-- colours from reference.png --></html>', [file('img/REFERENCE.PNG', 'PICTURE')]);
    const out = withoutReferencePicture(b);
    assert.deepEqual(names(out), ['index.html', 'js/app.js']);
    assert.equal(Buffer.from(out, 'base64').includes(Buffer.from('PICTURE')), false);
    assert.equal(readRootFile(out, 'index.html', 1000).text, '<html><!-- colours from reference.png --></html>');
    assert.deepEqual(readZip(out).map((f) => String(f.data)), ['<html><!-- colours from reference.png --></html>', 'let a = 1;']);
    assert.equal(withoutReferencePicture(out).includes(out), true);
});

test('an app that displays the picture keeps it, and other bundles are returned untouched', () => {
    for (const b of [withPicture('<img src="reference.png">'), withPicture('<link href=s.css>', [file('s.css', 'body{background:url(./reference.png)}')]),
        zip([file('index.html', 'hi'), file('myreference.png', 'x')]), zip([file('index.html', 'a file called reference.png')]), 'QUJD', '', null]) {
        assert.equal(withoutReferencePicture(b), b);
    }
    assert.equal(mayHoldReferencePicture('QUJD'), false);
});

test('a bundle that names the picture but cannot be rewritten is not handed out', () => {
    assert.equal(withoutReferencePicture(Buffer.from('PK broken reference.png').toString('base64')), null);
});
