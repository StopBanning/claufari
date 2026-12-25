/* global $, ObjC */
// Run by osascript (JavaScript for Automation), not by Node: draws one picture with the Mac's own
// drawing and writes it to standard output. The job comes as JSON on standard input:
//   { width, height, type: 'png' | 'jpeg' | 'bmp', quality, steps: [...] }
// Lengths are in pixels from the top left, as on a web page; the Mac counts from the bottom left.
// Words are drawn, never run.

ObjC.import('AppKit');

function run() { // eslint-disable-line no-unused-vars
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const job = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
  const { width, height } = job;
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, width, height, 8, 4, true, false, $.NSDeviceRGBColorSpace, width * 4, 32);
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.setCurrentContext(ctx);
  ctx.imageInterpolation = $.NSImageInterpolationHigh;
  const color = ([r, g, b, a]) => $.NSColor.colorWithDeviceRedGreenBlueAlpha(r / 255, g / 255, b / 255, a);
  const box = ([x, y, w, h], tall) => $.NSMakeRect(x, tall - y - h, w, h);

  // A window's rounded corners are see-through: on white, not on black.
  color([255, 255, 255, 1]).set;
  $.NSBezierPath.fillRect($.NSMakeRect(0, 0, width, height));

  const images = {};
  const load = (file) => {
    if (!images[file]) images[file] = $.NSBitmapImageRep.imageRepWithData($.NSData.dataWithContentsOfFile(file));
    return images[file];
  };
  // Cut out first and scaled after: scaling a part of a picture mixes in what lies beside it.
  const cut = (whole, [x, y, w, h]) => $.NSImage.alloc.initWithCGImageSize($.CGImageCreateWithImageInRect(whole.CGImage, $.CGRectMake(x, y, w, h)), $.NSMakeSize(w, h));

  for (const s of job.steps) {
    if (s.do === 'image') {
      const image = cut(load(s.file), s.from.map(Math.round));
      image.drawInRectFromRectOperationFraction(box(s.to, height), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
    } else if (s.do === 'rect') {
      color(s.color).set;
      $.NSBezierPath.bezierPathWithRect(box(s.to, height)).fill;
    } else if (s.do === 'circle') {
      const path = $.NSBezierPath.bezierPathWithOvalInRect(box([s.x - s.r, s.y - s.r, s.r * 2, s.r * 2], height));
      color(s.color).set;
      if (s.line) { path.lineWidth = s.line; path.stroke; } else path.fill;
    } else if (s.do === 'text') {
      const look = $.NSMutableDictionary.alloc.init;
      look.setObjectForKey($.NSFont.systemFontOfSize(s.size), $.NSFontAttributeName);
      look.setObjectForKey(color(s.color), $.NSForegroundColorAttributeName);
      const words = $(s.text);
      words.drawAtPointWithAttributes($.NSMakePoint(s.x, height - s.y - words.sizeWithAttributes(look).height / 2), look);
    }
  }
  ctx.flushGraphics;
  const kinds = { png: $.NSBitmapImageFileTypePNG, jpeg: $.NSBitmapImageFileTypeJPEG, bmp: $.NSBitmapImageFileTypeBMP };
  const data = rep.representationUsingTypeProperties(kinds[job.type], $({ NSImageCompressionFactor: job.quality || 0.8 }));
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
}
