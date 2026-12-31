/**
 * What the designer needs from Penpot's own manual, plus what went wrong in real runs. The manual is about 11,000 tokens
 * and stays in the conversation, so it was paid for again with every step.
 */
export const PENPOT_GUIDE = `This replaces the tool high_level_overview: do not call it. Call penpot_api_info only for one type or member that is missing here.

Working with it
- execute_code runs JavaScript in the open file and returns what you \`return\`. Build a whole section in one call. Return ids, names and sizes only, never whole shapes, and do not log what you return.
- When a call says that several sessions are connected, take the file named in the task or the plan, else the first one, and pass its sessionId in every call. Name that file in notes.md.
- \`storage\` keeps values and functions between calls, but may be empty after a reload of Penpot. Put your helpers there once.
- When a call says that Penpot is suspended or timed out, look at what is there before you repeat it. If it fails twice in a row, write that in your answer and stop.

Looking at what exists
- Pages: penpotUtils.getPages(). Overview: penpotUtils.shapeStructure(page.root, 2). Tokens: penpotUtils.tokenOverview(). Never return more than two levels, and never read an old page in full: read the one shape you need.
- To see a design, export one board. That is cheaper than reading its shapes.

Building
- Only the active page can be changed: await penpot.openPage(penpotUtils.getPageByName('Home')). penpot.createPage() does not open the new page. Get shapes again after you change the page, and check for null.
- penpot.createBoard(), createRectangle(), createEllipse(), createText('words'), createPath() with path.content = 'M 0 0 L 10 0 Z'. Then parent.appendChild(shape). Later children are on top.
- Size: shape.resize(w, h), because width and height are read-only. Position: penpotUtils.setParentXY(shape, x, y) after appendChild.
- Fills and strokes are replaced as whole arrays: shape.fills = [{ fillColor: '#1A2B3C', fillOpacity: 1 }]; shape.strokes = [{ strokeColor: '#1A2B3C', strokeWidth: 1, strokeStyle: 'solid', strokeOpacity: 1 }]. Radius: shape.borderRadius = 12.
- Gradient: { fillColorGradient: { type: 'linear', startX: 0, startY: 0, endX: 0, endY: 1, width: 1, stops: [{ color: '#FFFFFF', offset: 0, opacity: 1 }, { color: '#000000', offset: 1, opacity: 1 }] } }. Positions go from 0 to 1.
- Text: const font = penpot.fonts.findByName('Inter'); font.applyToText(text, font.variants.find((v) => v.fontWeight === '700') ?? font.variants[0]). Set the font first, then fontSize, lineHeight, letterSpacing and fills. For one line growType = 'auto-width'. For a paragraph resize(width, 100), then growType = 'auto-height', because resize sets it to fixed.
- Rows and columns: penpotUtils.addFlexLayout(board, 'row' or 'column'), then board.flex.rowGap, columnGap, horizontalPadding, verticalPadding, alignItems, justifyContent.
- Tokens: const set = penpot.library.local.tokens.addSet({ name: 'core' }); if (!set.active) set.toggleActive(); set.addToken({ type: 'color', name: 'color.ink', value: '#11120F' }). Set names have no "/" or spaces. A token name cannot be the start of another one ("type.body" and "type.body.small"). Use them with shape.applyToken(token, ['fill']).
- Measure after await penpot.waitForLayoutUpdate().

Pictures
- export_shape({ shapeId, format: 'png' }), one shape in each call. You see the picture, and ds-factory saves it by itself. Do not look for the file, do not convert it and do not start a server for it.
- Export a board when it is ready, look once, and correct everything you see in one call. Export it again after the last change, because the last picture is the one the human gets.`;

/**
 * Real icons as editable shapes. ds-factory fetches them, because Penpot cannot reach the icon service itself. Penpot
 * ignores the size in an SVG and keeps the line weight in resize, so the helper sets both.
 */
export const penpotIcons = (url: string): string => `ds-factory gives Penpot the icons. Put this helper into storage once, then call it with all icons of a section together:
storage.icons = async (names, size, color) => {
  const r = await fetch('${url}/icons/' + names.join(','));
  if (!r.ok) return 'failed: ' + (await r.text());
  const svgs = JSON.parse(await r.text());
  return Object.fromEntries(names.map((name) => {
    if (!svgs[name]) return [name, 'not in this set'];
    const scale = size / Number(svgs[name].split('height="')[1].split('"')[0]);
    const shape = penpot.createShapeFromSvg(svgs[name].replaceAll('currentColor', color).replace(/stroke-width="([0-9.]+)"/g, (_, w) => 'stroke-width="' + w * scale + '"'));
    shape.name = 'Icon: ' + name;
    shape.resize(size, size);
    return [name, shape.id];
  }));
};
return await storage.icons(['arrow-right', 'shopping-cart'], 24, '#1A2B3C');
The icons land on the open page: append each one to its board and place it. Make them in their final size. For a name that is "not in this set", try another word once.`;

/**
 * How a picture from this computer gets into Penpot without passing through the model. The upload runs on after the
 * call has ended, because it takes about 4 seconds for 300 KB and a call has a time limit.
 */
export const penpotPicture = (url: string, name: string): string => `ds-factory gives Penpot the ready pictures while you work. Make a rectangle with the proportions of the picture, then run this with its id, once for each place:
const place = async (name, id) => {
  const r = await fetch('${url}/' + name);
  if (!r.ok) return 'missing';
  const [mime, data] = (await r.text()).split(',');
  storage.pictures = { ...storage.pictures, [name]: 'loading' };
  penpot.uploadMediaData(name, Uint8Array.fromBase64(data), mime).then(
    (fillImage) => { penpot.currentPage.getShapeById(id).fills = [{ fillOpacity: 1, fillImage }]; storage.pictures[name] = 'done'; },
    (e) => { storage.pictures[name] = String(e); });
  return 'loading';
};
return await place('${name}', '<id of the rectangle>');
Go on with other parts of the same page meanwhile. Before you export, return storage.pictures: it says "done" when the picture is there. Put text over a picture only where it stays readable.`;
