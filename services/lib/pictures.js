// sharp, with only the picture types the hub takes. sharp opens far more (SVG, TIFF, HEIF, ...) and tells the type only after it has parsed the
// file, so the others are switched off: an upload of one fails before its decoder sees it. Use this instead of require('sharp').
const sharp = require('sharp');

sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ['VipsForeignLoadPng', 'VipsForeignLoadJpeg', 'VipsForeignLoadWebp', 'VipsForeignLoadNsgif'] });

module.exports = sharp;
