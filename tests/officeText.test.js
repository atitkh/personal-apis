const zip = require('./fixtures/miniZip');
const { officeText } = require('../services/officeText');

const W = (body) => `<w:document><w:body>${body}</w:body></w:document>`;
test('docx: paragraphs, tabs, breaks, entities', () => {
    const buf = zip({ 'word/document.xml': W('<w:p><w:r><w:t>Hello &amp; </w:t></w:r><w:r><w:t xml:space="preserve">world</w:t><w:tab/><w:t>x</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Lin&#233;</w:t><w:br/><w:t>two</w:t></w:r></w:p>') });
    expect(officeText(buf, '.docx')).toEqual({ status: 'ok', text: 'Hello & world\tx\n\nLiné\ntwo\n' });
    expect(officeText(zip({ 'word/document.xml': W('<w:p/>') }, { deflate: false }), 'docx').status).toBe('empty');
});
test('pptx: slides in numeric order with notes', () => {
    const s = (t) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
    const buf = zip({ 'ppt/slides/slide10.xml': s('ten'), 'ppt/slides/slide2.xml': s('two'), 'ppt/notesSlides/notesSlide2.xml': s('speaker note') });
    expect(officeText(buf, 'pptx').text).toBe('Slide 2\ntwo\n\nNotes:\nspeaker note\n\nSlide 10\nten\n');
});
test('xlsx: shared and inline strings, numbers, booleans, sparse columns, sheet names', () => {
    const buf = zip({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Scores &amp; co" sheetId="1" r:id="r1"/></sheets></workbook>',
        'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><r><t>A</t></r><r><t>nn</t></r></si></sst>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>note</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>3.5</v></c><c r="C2" t="b"><v>1</v></c></row></sheetData></worksheet>',
    });
    expect(officeText(buf, 'xlsx').text).toBe('Sheet: Scores & co\nName\t\tnote\nAnn\t3.5\tTRUE\n');
});
test('garbage and wrong types fail without throwing', () => {
    expect(officeText(Buffer.from('not a zip at all'), 'docx').status).toBe('failed');
    expect(officeText(zip({ 'a.xml': '<x/>' }), 'odt').status).toBe('failed');
});
