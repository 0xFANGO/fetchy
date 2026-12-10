import AppKit
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Tokens Schema

struct BrandTokens: Decodable {
	let name: String
	let motif: String
	let palette: Palette
	let icon: IconSpec

	struct Palette: Decodable {
		let obsidian: GradientStops3
		let vermilion: VermilionStops
		let ivory: GradientStops2
		let surface: SurfacePalette
	}

	struct GradientStops3: Decodable {
		let top: String
		let mid: String
		let bottom: String
	}

	struct GradientStops2: Decodable {
		let top: String
		let bottom: String
	}

	struct VermilionStops: Decodable {
		let specular: String
		let body: String
		let fold: String
		let ui: String
	}

	struct SurfacePalette: Decodable {
		let paper: String
		let elevated: String
		let ink: String
		let muted: String
		let line: String
	}

	struct IconSpec: Decodable {
		let masterSize: Double
		let squircle: SquircleSpec
		let `extension`: ExtensionSpec
		let opticalSmallMaxPx: Double
		let ribbon: RibbonSpec
		let play: PlaySpec
	}

	struct SquircleSpec: Decodable {
		let origin: Double
		let size: Double
		let cornerRadius: Double
	}

	struct ExtensionSpec: Decodable {
		let insetRatio: Double
		let cornerRadiusRatio: Double
	}

	struct RibbonSpec: Decodable {
		let x: Double
		let y: Double
		let width: Double
		let height: Double
		let notchDepth: Double
		let topCornerRadius: Double
		let notchCornerRadius: Double
	}

	struct PlaySpec: Decodable {
		let opticalOffsetX: Double
		let centerY: Double
		let width: Double
		let height: Double
		let cornerRadius: Double
		let smallScale: Double
	}
}

// MARK: - Color & Geometry Helpers

let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

func cgColor(_ hex: String, alpha: CGFloat = 1.0) -> CGColor {
	var cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines)
	if cleaned.hasPrefix("#") { cleaned.removeFirst() }
	guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else {
		fatalError("Invalid hex color: \(hex)")
	}
	let r = CGFloat((value >> 16) & 0xFF) / 255.0
	let g = CGFloat((value >> 8) & 0xFF) / 255.0
	let b = CGFloat(value & 0xFF) / 255.0
	return CGColor(colorSpace: sRGB, components: [r, g, b, alpha])!
}

func nsColor(_ hex: String, alpha: CGFloat = 1.0) -> NSColor {
	NSColor(cgColor: cgColor(hex, alpha: alpha))!
}

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat) -> CGColor {
	CGColor(colorSpace: sRGB, components: [r / 255.0, g / 255.0, b / 255.0, a])!
}

func linearGradient(_ stops: [(CGFloat, CGColor)]) -> CGGradient {
	let colors = stops.map { $0.1 } as CFArray
	let locations = stops.map { $0.0 }
	return CGGradient(colorsSpace: sRGB, colors: colors, locations: locations)!
}

func continuousSquirclePath(in rect: CGRect, cornerRadius: CGFloat) -> CGPath {
	RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).path(in: rect).cgPath
}

func ribbonPath(
	rect: CGRect,
	notchDepth: CGFloat,
	topRadius: CGFloat,
	notchRadius: CGFloat
) -> CGPath {
	let x = rect.minX
	let y = rect.minY
	let w = rect.width
	let h = rect.height
	let pTL = CGPoint(x: x, y: y)
	let pTR = CGPoint(x: x + w, y: y)
	let pBR = CGPoint(x: x + w, y: y + h)
	let pApex = CGPoint(x: x + w * 0.5, y: y + h - notchDepth)
	let pBL = CGPoint(x: x, y: y + h)

	let path = CGMutablePath()
	path.move(to: CGPoint(x: x + w * 0.5, y: y))
	path.addArc(tangent1End: pTR, tangent2End: pBR, radius: topRadius)
	path.addArc(tangent1End: pBR, tangent2End: pApex, radius: notchRadius)
	path.addArc(tangent1End: pApex, tangent2End: pBL, radius: notchRadius)
	path.addArc(tangent1End: pBL, tangent2End: pTL, radius: notchRadius)
	path.addArc(tangent1End: pTL, tangent2End: pTR, radius: topRadius)
	path.closeSubpath()
	return path
}

func playPrismPath(
	centerX: CGFloat,
	centerY: CGFloat,
	width: CGFloat,
	height: CGFloat,
	cornerRadius: CGFloat
) -> CGPath {
	let pTop = CGPoint(x: centerX - width * 0.5, y: centerY - height * 0.5)
	let pRight = CGPoint(x: centerX + width * 0.5, y: centerY)
	let pBot = CGPoint(x: centerX - width * 0.5, y: centerY + height * 0.5)

	let path = CGMutablePath()
	path.move(to: CGPoint(x: centerX - width * 0.5, y: centerY))
	path.addArc(tangent1End: pTop, tangent2End: pRight, radius: cornerRadius)
	path.addArc(tangent1End: pRight, tangent2End: pBot, radius: cornerRadius)
	path.addArc(tangent1End: pBot, tangent2End: pTop, radius: cornerRadius)
	path.closeSubpath()
	return path
}

// MARK: - Canvas Rendering

func renderPNG(width: Int, height: Int, to url: URL, draw: (CGContext) -> Void) throws {
	let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
	guard
		let ctx = CGContext(
			data: nil,
			width: width,
			height: height,
			bitsPerComponent: 8,
			bytesPerRow: width * 4,
			space: sRGB,
			bitmapInfo: bitmapInfo
		)
	else {
		fatalError("Failed to allocate CGContext \(width)x\(height)")
	}
	ctx.interpolationQuality = .high
	ctx.setShouldAntialias(true)
	ctx.setAllowsAntialiasing(true)
	ctx.setShouldSmoothFonts(true)
	ctx.setAllowsFontSmoothing(true)

	// Flip to intuitive top-left origin coordinate space.
	ctx.translateBy(x: 0, y: CGFloat(height))
	ctx.scaleBy(x: 1, y: -1)

	draw(ctx)

	guard let image = ctx.makeImage() else {
		fatalError("Failed to capture CGImage for \(url.path)")
	}
	try FileManager.default.createDirectory(
		at: url.deletingLastPathComponent(),
		withIntermediateDirectories: true
	)
	guard
		let dest = CGImageDestinationCreateWithURL(
			url as CFURL,
			UTType.png.identifier as CFString,
			1,
			nil
		)
	else {
		fatalError("Failed to create PNG destination at \(url.path)")
	}
	CGImageDestinationAddImage(dest, image, nil)
	guard CGImageDestinationFinalize(dest) else {
		fatalError("Failed to write PNG to \(url.path)")
	}
}

func withAppKitText(_ ctx: CGContext, _ body: () -> Void) {
	NSGraphicsContext.saveGraphicsState()
	let gc = NSGraphicsContext(cgContext: ctx, flipped: true)
	NSGraphicsContext.current = gc
	body()
	NSGraphicsContext.restoreGraphicsState()
}

// MARK: - Icon Renderer ("The Collector's Folio Ribbon")

enum IconFraming {
	case macOS
	case browserExtension
}

func drawFetchyIcon(
	in ctx: CGContext,
	rect targetRect: CGRect,
	tokens: BrandTokens,
	framing: IconFraming,
	pixelSize: Int
) {
	let spec = tokens.icon
	let master = CGFloat(spec.masterSize)
	let isSmall = Double(pixelSize) <= spec.opticalSmallMaxPx

	ctx.saveGState()
	ctx.translateBy(x: targetRect.minX, y: targetRect.minY)
	let globalScale = targetRect.width / master

	// Determine squircle bounds in master 1024 space.
	let squircleRect: CGRect
	let squircleRadius: CGFloat
	let contentScale: CGFloat
	switch framing {
	case .macOS:
		let o = CGFloat(spec.squircle.origin)
		let s = CGFloat(spec.squircle.size)
		squircleRect = CGRect(x: o, y: o, width: s, height: s)
		squircleRadius = CGFloat(spec.squircle.cornerRadius)
		contentScale = 1.0
	case .browserExtension:
		let inset = master * CGFloat(spec.extension.insetRatio)
		let s = master - inset * 2.0
		squircleRect = CGRect(x: inset, y: inset, width: s, height: s)
		squircleRadius = s * CGFloat(spec.extension.cornerRadiusRatio)
		contentScale = s / CGFloat(spec.squircle.size)
	}

	ctx.scaleBy(x: globalScale, y: globalScale)
	let squircle = continuousSquirclePath(in: squircleRect, cornerRadius: squircleRadius)

	// 1. Dual-layer Dock shadow beneath squircle (note: CG shadow y is device-up, so negative = downward).
	switch framing {
	case .macOS:
		let ambientScale: CGFloat = isSmall ? 0.65 : 1.0
		ctx.saveGState()
		ctx.setShadow(
			offset: CGSize(width: 0, height: -18 * globalScale * ambientScale),
			blur: 28 * globalScale * ambientScale,
			color: rgba(0, 0, 0, 0.34)
		)
		ctx.addPath(squircle)
		ctx.setFillColor(cgColor(tokens.palette.obsidian.bottom))
		ctx.fillPath()
		ctx.restoreGState()

		ctx.saveGState()
		ctx.setShadow(
			offset: CGSize(width: 0, height: -4 * globalScale),
			blur: 8 * globalScale,
			color: rgba(0, 0, 0, 0.22)
		)
		ctx.addPath(squircle)
		ctx.setFillColor(cgColor(tokens.palette.obsidian.bottom))
		ctx.fillPath()
		ctx.restoreGState()
	case .browserExtension:
		if !isSmall {
			ctx.saveGState()
			ctx.setShadow(
				offset: CGSize(width: 0, height: -6 * globalScale),
				blur: 10 * globalScale,
				color: rgba(0, 0, 0, 0.20)
			)
			ctx.addPath(squircle)
			ctx.setFillColor(cgColor(tokens.palette.obsidian.bottom))
			ctx.fillPath()
			ctx.restoreGState()
		}
	}

	// 2. Folio base plate (clipped to continuous squircle).
	ctx.saveGState()
	ctx.addPath(squircle)
	ctx.clip()

	let baseGrad = linearGradient([
		(0.0, cgColor(tokens.palette.obsidian.top)),
		(0.50, cgColor(tokens.palette.obsidian.mid)),
		(1.0, cgColor(tokens.palette.obsidian.bottom)),
	])
	ctx.drawLinearGradient(
		baseGrad,
		start: CGPoint(x: squircleRect.midX, y: squircleRect.minY),
		end: CGPoint(x: squircleRect.midX, y: squircleRect.maxY),
		options: []
	)

	// Overhead studio radial sheen for archival folio depth.
	let sheenGrad = linearGradient([
		(0.0, rgba(255, 248, 236, 0.085)),
		(0.60, rgba(255, 248, 236, 0.025)),
		(1.0, rgba(255, 248, 236, 0.0)),
	])
	ctx.drawRadialGradient(
		sheenGrad,
		startCenter: CGPoint(x: squircleRect.midX, y: squircleRect.minY + squircleRect.height * 0.08),
		startRadius: 0,
		endCenter: CGPoint(x: squircleRect.midX, y: squircleRect.minY + squircleRect.height * 0.14),
		endRadius: squircleRect.width * 0.72,
		options: []
	)

	// Ultra-subtle warm vermilion bounce light near lower folio edge.
	let bounceGrad = linearGradient([
		(0.0, rgba(228, 87, 58, 0.055)),
		(1.0, rgba(228, 87, 58, 0.0)),
	])
	ctx.drawRadialGradient(
		bounceGrad,
		startCenter: CGPoint(x: squircleRect.midX, y: squircleRect.maxY - squircleRect.height * 0.10),
		startRadius: 0,
		endCenter: CGPoint(x: squircleRect.midX, y: squircleRect.maxY - squircleRect.height * 0.10),
		endRadius: squircleRect.width * 0.50,
		options: []
	)

	// Recessed archival inner frame (omitted at optical small sizes <= 32px).
	if !isSmall {
		let inset = 34.0 * contentScale
		let innerRect = squircleRect.insetBy(dx: inset, dy: inset)
		let innerRadius = max(12.0, squircleRadius - inset)
		let innerPath = continuousSquirclePath(in: innerRect, cornerRadius: innerRadius)
		ctx.saveGState()
		ctx.addPath(innerPath)
		ctx.setStrokeColor(rgba(255, 250, 242, 0.065))
		ctx.setLineWidth(1.5 * contentScale)
		ctx.strokePath()
		ctx.restoreGState()
	}

	// Top specular rim highlight + subtle grounded bottom inner rim.
	ctx.saveGState()
	let rimWidth: CGFloat = (isSmall ? 2.5 : 1.75) * contentScale
	ctx.addPath(squircle)
	ctx.setLineWidth(rimWidth * 2.0)  // clipped to squircle -> inner half = rimWidth
	ctx.replacePathWithStrokedPath()
	ctx.clip()
	let rimGrad = linearGradient([
		(0.0, rgba(255, 250, 242, 0.24)),
		(0.32, rgba(255, 250, 242, 0.04)),
		(0.75, rgba(0, 0, 0, 0.0)),
		(1.0, rgba(0, 0, 0, 0.30)),
	])
	ctx.drawLinearGradient(
		rimGrad,
		start: CGPoint(x: squircleRect.midX, y: squircleRect.minY),
		end: CGPoint(x: squircleRect.midX, y: squircleRect.maxY),
		options: []
	)
	ctx.restoreGState()

	// 3. Sculpted vertical bookmark ribbon (mapped cleanly from master center 512,512).
	let center = CGPoint(x: squircleRect.midX, y: squircleRect.midY)
	let smallRibbonBoost: CGFloat = isSmall ? 1.05 : 1.0
	let ribbonW = CGFloat(spec.ribbon.width) * contentScale * smallRibbonBoost
	let ribbonH = CGFloat(spec.ribbon.height) * contentScale * (isSmall ? 1.03 : 1.0)
	let masterRibbonCenterY = CGFloat(spec.ribbon.y + spec.ribbon.height * 0.5)
	let ribbonCenterY = center.y + (masterRibbonCenterY - master * 0.5) * contentScale
	let ribbonRect = CGRect(
		x: center.x - ribbonW * 0.5,
		y: ribbonCenterY - ribbonH * 0.5,
		width: ribbonW,
		height: ribbonH
	)
	let notchDepth = CGFloat(spec.ribbon.notchDepth) * contentScale * (isSmall ? 1.02 : 1.0)
	let ribbon = ribbonPath(
		rect: ribbonRect,
		notchDepth: notchDepth,
		topRadius: CGFloat(spec.ribbon.topCornerRadius) * contentScale,
		notchRadius: CGFloat(spec.ribbon.notchCornerRadius) * contentScale
	)

	// Grounded cast shadow onto obsidian plate.
	ctx.saveGState()
	ctx.setShadow(
		offset: CGSize(width: 0, height: -16 * globalScale * contentScale),
		blur: 24 * globalScale * contentScale,
		color: rgba(0, 0, 0, 0.45)
	)
	ctx.addPath(ribbon)
	ctx.setFillColor(cgColor(tokens.palette.vermilion.body))
	ctx.fillPath()
	ctx.restoreGState()

	// Tight contact shadow directly beneath ribbon.
	ctx.saveGState()
	ctx.setShadow(
		offset: CGSize(width: 0, height: -4 * globalScale * contentScale),
		blur: 6 * globalScale * contentScale,
		color: rgba(0, 0, 0, 0.28)
	)
	ctx.addPath(ribbon)
	ctx.setFillColor(cgColor(tokens.palette.vermilion.body))
	ctx.fillPath()
	ctx.restoreGState()

	// Silk-enamel ribbon fill + specular sheen + top edge stroke.
	ctx.saveGState()
	ctx.addPath(ribbon)
	ctx.clip()

	let ribbonGrad = linearGradient([
		(0.0, cgColor(tokens.palette.vermilion.specular)),
		(0.36, cgColor(tokens.palette.vermilion.body)),
		(0.84, cgColor("#CD3E22")),
		(1.0, cgColor(tokens.palette.vermilion.fold)),
	])
	ctx.drawLinearGradient(
		ribbonGrad,
		start: CGPoint(x: ribbonRect.midX, y: ribbonRect.minY),
		end: CGPoint(x: ribbonRect.midX, y: ribbonRect.maxY),
		options: []
	)

	// Subtle silk top-center sheen.
	let silkSheen = linearGradient([
		(0.0, rgba(255, 232, 214, 0.16)),
		(0.65, rgba(255, 232, 214, 0.03)),
		(1.0, rgba(255, 232, 214, 0.0)),
	])
	ctx.drawRadialGradient(
		silkSheen,
		startCenter: CGPoint(x: ribbonRect.midX, y: ribbonRect.minY + ribbonRect.height * 0.06),
		startRadius: 0,
		endCenter: CGPoint(x: ribbonRect.midX, y: ribbonRect.minY + ribbonRect.height * 0.18),
		endRadius: ribbonRect.width * 0.78,
		options: []
	)

	// Subtle side depth shading so ribbon reads with gentle cylindrical silk tension.
	let sideShade = linearGradient([
		(0.0, rgba(96, 16, 6, 0.14)),
		(0.14, rgba(96, 16, 6, 0.0)),
		(0.86, rgba(96, 16, 6, 0.0)),
		(1.0, rgba(96, 16, 6, 0.14)),
	])
	ctx.drawLinearGradient(
		sideShade,
		start: CGPoint(x: ribbonRect.minX, y: ribbonRect.midY),
		end: CGPoint(x: ribbonRect.maxX, y: ribbonRect.midY),
		options: []
	)

	// Delicate top specular stroke clipped inside ribbon.
	ctx.saveGState()
	ctx.addPath(ribbon)
	ctx.setLineWidth(3.5 * contentScale)
	ctx.replacePathWithStrokedPath()
	ctx.clip()
	let ribbonRim = linearGradient([
		(0.0, rgba(255, 236, 222, 0.48)),
		(0.28, rgba(255, 236, 222, 0.06)),
		(0.75, rgba(110, 20, 8, 0.0)),
		(1.0, rgba(110, 20, 8, 0.24)),
	])
	ctx.drawLinearGradient(
		ribbonRim,
		start: CGPoint(x: ribbonRect.midX, y: ribbonRect.minY),
		end: CGPoint(x: ribbonRect.midX, y: ribbonRect.maxY),
		options: []
	)
	ctx.restoreGState()
	ctx.restoreGState()  // end ribbon clip

	// 4. Optically centered carved ivory play prism inside ribbon's upper solid body.
	let playScale = contentScale * (isSmall ? CGFloat(spec.play.smallScale) : 1.0)
	let playCenterX = center.x + CGFloat(spec.play.opticalOffsetX) * playScale
	let playCenterY = center.y + (CGFloat(spec.play.centerY) - master * 0.5) * contentScale
	let playW = CGFloat(spec.play.width) * playScale
	let playH = CGFloat(spec.play.height) * playScale
	let playR = CGFloat(spec.play.cornerRadius) * playScale
	let playPath = playPrismPath(
		centerX: playCenterX,
		centerY: playCenterY,
		width: playW,
		height: playH,
		cornerRadius: playR
	)

	// Subtle warm cast shadow on the vermilion ribbon.
	ctx.saveGState()
	ctx.setShadow(
		offset: CGSize(width: 0, height: -5 * globalScale * contentScale),
		blur: 10 * globalScale * contentScale,
		color: rgba(105, 22, 8, 0.34)
	)
	ctx.addPath(playPath)
	ctx.setFillColor(cgColor(tokens.palette.ivory.top))
	ctx.fillPath()
	ctx.restoreGState()

	// Warm ivory vertical gradient fill + delicate top edge polish.
	ctx.saveGState()
	ctx.addPath(playPath)
	ctx.clip()
	let ivoryGrad = linearGradient([
		(0.0, cgColor(tokens.palette.ivory.top)),
		(0.55, cgColor("#FAF4EA")),
		(1.0, cgColor(tokens.palette.ivory.bottom)),
	])
	ctx.drawLinearGradient(
		ivoryGrad,
		start: CGPoint(x: playCenterX, y: playCenterY - playH * 0.5),
		end: CGPoint(x: playCenterX, y: playCenterY + playH * 0.5),
		options: []
	)
	if !isSmall {
		ctx.saveGState()
		ctx.addPath(playPath)
		ctx.setLineWidth(2.4 * playScale)
		ctx.replacePathWithStrokedPath()
		ctx.clip()
		let ivoryRim = linearGradient([
			(0.0, rgba(255, 255, 255, 0.85)),
			(0.45, rgba(255, 255, 255, 0.0)),
			(1.0, rgba(190, 168, 144, 0.25)),
		])
		ctx.drawLinearGradient(
			ivoryRim,
			start: CGPoint(x: playCenterX, y: playCenterY - playH * 0.5),
			end: CGPoint(x: playCenterX, y: playCenterY + playH * 0.5),
			options: []
		)
		ctx.restoreGState()
	}
	ctx.restoreGState()

	ctx.restoreGState()  // end squircle clip
	ctx.restoreGState()  // end icon transform
}

// MARK: - DMG Background Renderer (660x400 @1x / 1320x800 @2x)

func drawDMGBackground(in ctx: CGContext, scale: CGFloat, tokens: BrandTokens) {
	let width: CGFloat = 660
	let height: CGFloat = 400

	ctx.saveGState()
	ctx.scaleBy(x: scale, y: scale)

	// Warm archival paper surface with gentle top-center illumination.
	let paperGrad = linearGradient([
		(0.0, cgColor(tokens.palette.surface.paper)),
		(1.0, cgColor("#F4F0E8")),
	])
	ctx.drawLinearGradient(
		paperGrad,
		start: CGPoint(x: width * 0.5, y: 0),
		end: CGPoint(x: width * 0.5, y: height),
		options: []
	)

	let topGlow = linearGradient([
		(0.0, rgba(255, 253, 249, 0.85)),
		(1.0, rgba(255, 253, 249, 0.0)),
	])
	ctx.drawRadialGradient(
		topGlow,
		startCenter: CGPoint(x: width * 0.5, y: 50),
		startRadius: 0,
		endCenter: CGPoint(x: width * 0.5, y: 90),
		endRadius: 340,
		options: []
	)

	// Restrained archival border frame.
	let frameRect = CGRect(x: 18, y: 18, width: width - 36, height: height - 36)
	let framePath = continuousSquirclePath(in: frameRect, cornerRadius: 14)
	ctx.saveGState()
	ctx.addPath(framePath)
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line, alpha: 0.90))
	ctx.setLineWidth(1.0)
	ctx.strokePath()
	ctx.restoreGState()

	// Subtle top archival eyebrow.
	withAppKitText(ctx) {
		let eyebrowStyle = NSMutableParagraphStyle()
		eyebrowStyle.alignment = .center
		let eyebrowAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 10.5, weight: .semibold),
			.foregroundColor: nsColor(tokens.palette.surface.muted, alpha: 0.85),
			.kern: 2.0,
			.paragraphStyle: eyebrowStyle,
		]
		let eyebrow = NSAttributedString(string: "FETCHY  ·  MACOS", attributes: eyebrowAttrs)
		eyebrow.draw(in: CGRect(x: 0, y: 38, width: width, height: 18))
	}

	// Subtle landing zone guides centered at Finder icon slots: left (184, 182) and right (476, 182).
	let leftCenter = CGPoint(x: 184, y: 182)
	let rightCenter = CGPoint(x: 476, y: 182)

	// Right drop zone subtle dashed archival target so destination is immediately inviting.
	let targetRect = CGRect(x: rightCenter.x - 72, y: rightCenter.y - 72, width: 144, height: 144)
	let targetPath = continuousSquirclePath(in: targetRect, cornerRadius: 28)
	ctx.saveGState()
	ctx.addPath(targetPath)
	ctx.setFillColor(cgColor(tokens.palette.surface.elevated, alpha: 0.28))
	ctx.fillPath()
	ctx.addPath(targetPath)
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line, alpha: 0.85))
	ctx.setLineWidth(1.25)
	ctx.setLineDash(phase: 0, lengths: [5, 5])
	ctx.strokePath()
	ctx.restoreGState()

	// Refined directional arrow medallion centered at (330, 182).
	let arrowCenter = CGPoint(x: 330, y: 182)
	let circleRect = CGRect(x: arrowCenter.x - 24, y: arrowCenter.y - 24, width: 48, height: 48)
	ctx.saveGState()
	ctx.setShadow(
		offset: CGSize(width: 0, height: -2 * scale),
		blur: 8 * scale,
		color: rgba(31, 36, 32, 0.08)
	)
	ctx.setFillColor(cgColor("#FFFDF9"))
	ctx.fillEllipse(in: circleRect)
	ctx.restoreGState()

	ctx.saveGState()
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line))
	ctx.setLineWidth(1.0)
	ctx.strokeEllipse(in: circleRect)
	ctx.restoreGState()

	// Subtle dotted guide lines connecting left icon -> medallion -> right drop zone.
	ctx.saveGState()
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line, alpha: 0.95))
	ctx.setLineWidth(1.25)
	ctx.setLineCap(.round)
	ctx.setLineDash(phase: 0, lengths: [2, 5])
	ctx.move(to: CGPoint(x: leftCenter.x + 80, y: arrowCenter.y))
	ctx.addLine(to: CGPoint(x: arrowCenter.x - 32, y: arrowCenter.y))
	ctx.move(to: CGPoint(x: arrowCenter.x + 32, y: arrowCenter.y))
	ctx.addLine(to: CGPoint(x: rightCenter.x - 84, y: arrowCenter.y))
	ctx.strokePath()
	ctx.restoreGState()

	// Crisp vermilion arrow inside the medallion.
	ctx.saveGState()
	ctx.setStrokeColor(cgColor(tokens.palette.vermilion.ui))
	ctx.setLineWidth(2.4)
	ctx.setLineCap(.round)
	ctx.setLineJoin(.round)
	ctx.move(to: CGPoint(x: arrowCenter.x - 10, y: arrowCenter.y))
	ctx.addLine(to: CGPoint(x: arrowCenter.x + 9, y: arrowCenter.y))
	ctx.move(to: CGPoint(x: arrowCenter.x + 2.5, y: arrowCenter.y - 6.5))
	ctx.addLine(to: CGPoint(x: arrowCenter.x + 9.5, y: arrowCenter.y))
	ctx.addLine(to: CGPoint(x: arrowCenter.x + 2.5, y: arrowCenter.y + 6.5))
	ctx.strokePath()
	ctx.restoreGState()

	// Clean minimal bottom caption.
	withAppKitText(ctx) {
		let centerStyle = NSMutableParagraphStyle()
		centerStyle.alignment = .center

		let primaryAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 13.5, weight: .medium),
			.foregroundColor: nsColor(tokens.palette.surface.ink),
			.kern: -0.1,
			.paragraphStyle: centerStyle,
		]
		NSAttributedString(string: "Drag Fetchy to Applications", attributes: primaryAttrs)
			.draw(in: CGRect(x: 40, y: 318, width: width - 80, height: 22))

		let secondaryAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 11.5, weight: .regular),
			.foregroundColor: nsColor(tokens.palette.surface.muted),
			.paragraphStyle: centerStyle,
		]
		NSAttributedString(string: "将 Fetchy 拖入「应用程序」文件夹以完成安装", attributes: secondaryAttrs)
			.draw(in: CGRect(x: 40, y: 342, width: width - 80, height: 20))
	}

	ctx.restoreGState()
}

// MARK: - Social Preview OG Card Renderer (1200x630)

func drawSocialOGCard(in ctx: CGContext, tokens: BrandTokens) {
	let width: CGFloat = 1200
	let height: CGFloat = 630

	// 1. Warm archival paper ground with subtle studio warmth.
	let paperGrad = linearGradient([
		(0.0, cgColor(tokens.palette.surface.paper)),
		(1.0, cgColor("#F3EFE6")),
	])
	ctx.drawLinearGradient(
		paperGrad,
		start: CGPoint(x: 0, y: 0),
		end: CGPoint(x: width, y: height),
		options: []
	)

	// Warm radial glow behind icon on the left.
	let iconGlow = linearGradient([
		(0.0, rgba(255, 253, 249, 0.95)),
		(0.60, rgba(255, 250, 244, 0.35)),
		(1.0, rgba(255, 250, 244, 0.0)),
	])
	ctx.drawRadialGradient(
		iconGlow,
		startCenter: CGPoint(x: 270, y: 315),
		startRadius: 20,
		endCenter: CGPoint(x: 270, y: 315),
		endRadius: 340,
		options: []
	)

	// Ultra-subtle vermilion ambient wash in bottom-left corner.
	let warmWash = linearGradient([
		(0.0, rgba(228, 87, 58, 0.055)),
		(1.0, rgba(228, 87, 58, 0.0)),
	])
	ctx.drawRadialGradient(
		warmWash,
		startCenter: CGPoint(x: 190, y: 560),
		startRadius: 0,
		endCenter: CGPoint(x: 190, y: 560),
		endRadius: 360,
		options: []
	)

	// 2. Refined archival outer border frame.
	let outerFrame = CGRect(x: 28, y: 28, width: width - 56, height: height - 56)
	let framePath = continuousSquirclePath(in: outerFrame, cornerRadius: 24)
	ctx.saveGState()
	ctx.addPath(framePath)
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line))
	ctx.setLineWidth(1.5)
	ctx.strokePath()
	ctx.restoreGState()

	// 3. Left column: crisp 3D-feel Fetchy macOS AppIcon.
	let iconRect = CGRect(x: 84, y: 129, width: 372, height: 372)
	drawFetchyIcon(in: ctx, rect: iconRect, tokens: tokens, framing: .macOS, pixelSize: 512)

	// 4. Right column: crisp editorial typography & 6-platform pill strip.
	let colX: CGFloat = 492
	let colWidth: CGFloat = 636

	// Eyebrow indicator dot.
	ctx.saveGState()
	ctx.setFillColor(cgColor(tokens.palette.vermilion.ui))
	ctx.fillEllipse(in: CGRect(x: colX, y: 147, width: 8, height: 8))
	ctx.restoreGState()

	withAppKitText(ctx) {
		let eyebrowAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 13.5, weight: .semibold),
			.foregroundColor: nsColor(tokens.palette.vermilion.ui),
			.kern: 1.8,
		]
		NSAttributedString(string: "LOCAL-FIRST ARCHIVER  ·  MACOS & CHROME", attributes: eyebrowAttrs)
			.draw(at: CGPoint(x: colX + 18, y: 142))

		// Headline: Fetchy
		let titleAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 80, weight: .bold),
			.foregroundColor: nsColor(tokens.palette.surface.ink),
			.kern: -2.4,
		]
		NSAttributedString(string: "Fetchy", attributes: titleAttrs)
			.draw(at: CGPoint(x: colX - 3, y: 170))

		// Subtitle
		let subtitlePara = NSMutableParagraphStyle()
		subtitlePara.lineSpacing = 7
		let subtitleAttrs: [NSAttributedString.Key: Any] = [
			.font: NSFont.systemFont(ofSize: 27, weight: .regular),
			.foregroundColor: nsColor("#464C47"),
			.kern: -0.3,
			.paragraphStyle: subtitlePara,
		]
		NSAttributedString(
			string: "Save videos, posts & collections\nlocally on your Mac.",
			attributes: subtitleAttrs
		).draw(in: CGRect(x: colX, y: 278, width: colWidth, height: 92))
	}

	// 6-platform pill strip (measured first so horizontal rule aligns flush with strip).
	let platforms = ["YouTube", "Bilibili", "X", "Xiaohongshu", "Douyin", "Instagram"]
	let pillFont = NSFont.systemFont(ofSize: 14.5, weight: .medium)
	let pillAttrs: [NSAttributedString.Key: Any] = [
		.font: pillFont,
		.foregroundColor: nsColor(tokens.palette.surface.ink),
		.kern: -0.1,
	]
	let pillY: CGFloat = 416
	let pillHeight: CGFloat = 34
	let padX: CGFloat = 13.5
	let gapX: CGFloat = 8.5

	let pillLayouts: [(NSAttributedString, CGSize, CGFloat)] = platforms.map { name in
		let label = NSAttributedString(string: name, attributes: pillAttrs)
		let size = label.size()
		let width = max(52.0, ceil(size.width) + padX * 2.0 + 10.0)
		return (label, size, width)
	}
	let totalStripWidth =
		pillLayouts.reduce(0.0) { $0 + $1.2 } + gapX * CGFloat(max(0, pillLayouts.count - 1))

	// Subtle horizontal divider rule flush with pill strip.
	ctx.saveGState()
	ctx.setStrokeColor(cgColor(tokens.palette.surface.line))
	ctx.setLineWidth(1.25)
	ctx.move(to: CGPoint(x: colX, y: 390))
	ctx.addLine(to: CGPoint(x: colX + totalStripWidth, y: 390))
	ctx.strokePath()
	ctx.restoreGState()

	var cursorX = colX
	for (label, textSize, pillW) in pillLayouts {
		let pillRect = CGRect(x: cursorX, y: pillY, width: pillW, height: pillHeight)
		let pillPath = CGPath(
			roundedRect: pillRect,
			cornerWidth: pillHeight * 0.5,
			cornerHeight: pillHeight * 0.5,
			transform: nil
		)

		ctx.saveGState()
		ctx.addPath(pillPath)
		ctx.setFillColor(cgColor(tokens.palette.surface.elevated))
		ctx.fillPath()
		ctx.addPath(pillPath)
		ctx.setStrokeColor(cgColor(tokens.palette.surface.line))
		ctx.setLineWidth(1.0)
		ctx.strokePath()

		// Tiny archival vermilion pip inside pill.
		let contentW = 5.0 + 6.0 + textSize.width
		let contentStartX = cursorX + (pillW - contentW) * 0.5
		ctx.setFillColor(cgColor(tokens.palette.vermilion.body, alpha: 0.85))
		ctx.fillEllipse(
			in: CGRect(x: contentStartX, y: pillY + pillHeight * 0.5 - 2.5, width: 5, height: 5)
		)
		ctx.restoreGState()

		withAppKitText(ctx) {
			let textY = pillY + (pillHeight - textSize.height) * 0.5 - 0.5
			label.draw(at: CGPoint(x: contentStartX + 11.0, y: textY))
		}
		cursorX += pillW + gapX
	}

	// Footer archival signature aligned with lower icon baseline.
	withAppKitText(ctx) {
		let monoFont = NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular)
		let footerAttrs: [NSAttributedString.Key: Any] = [
			.font: monoFont,
			.foregroundColor: nsColor(tokens.palette.surface.muted),
		]
		NSAttributedString(string: "AGPL-3.0  ·  github.com/0xFANGO/fetchy", attributes: footerAttrs)
			.draw(at: CGPoint(x: colX, y: 486))
	}
}

// MARK: - CLI Entry Point

func parseArgs() -> (tokensPath: String, rootPath: String, iconsetPath: String) {
	let args = CommandLine.arguments
	var tokensPath = "assets/brand/tokens.json"
	var rootPath = FileManager.default.currentDirectoryPath
	var iconsetPath = ""

	var i = 1
	while i < args.count {
		switch args[i] {
		case "--tokens":
			i += 1
			if i < args.count { tokensPath = args[i] }
		case "--root":
			i += 1
			if i < args.count { rootPath = args[i] }
		case "--iconset":
			i += 1
			if i < args.count { iconsetPath = args[i] }
		default:
			break
		}
		i += 1
	}
	if iconsetPath.isEmpty {
		iconsetPath = URL(fileURLWithPath: rootPath)
			.appendingPathComponent("assets/brand/Fetchy.iconset").path
	}
	return (tokensPath, rootPath, iconsetPath)
}

do {
	let (tokensPath, rootPath, iconsetPath) = parseArgs()
	let rootURL = URL(fileURLWithPath: rootPath)
	let tokensURL = URL(fileURLWithPath: tokensPath, relativeTo: rootURL)
	let iconsetURL = URL(fileURLWithPath: iconsetPath)

	let data = try Data(contentsOf: tokensURL)
	let tokens = try JSONDecoder().decode(BrandTokens.self, from: data)

	// 1. Master macOS AppIcon-1024.png
	try renderPNG(
		width: 1024,
		height: 1024,
		to: rootURL.appendingPathComponent("assets/brand/AppIcon-1024.png")
	) { ctx in
		drawFetchyIcon(
			in: ctx,
			rect: CGRect(x: 0, y: 0, width: 1024, height: 1024),
			tokens: tokens,
			framing: .macOS,
			pixelSize: 1024
		)
	}

	// 2. All 10 standard macOS .iconset slots
	let iconsetSlots: [(String, Int)] = [
		("icon_16x16.png", 16),
		("icon_16x16@2x.png", 32),
		("icon_32x32.png", 32),
		("icon_32x32@2x.png", 64),
		("icon_128x128.png", 128),
		("icon_128x128@2x.png", 256),
		("icon_256x256.png", 256),
		("icon_256x256@2x.png", 512),
		("icon_512x512.png", 512),
		("icon_512x512@2x.png", 1024),
	]
	for (filename, px) in iconsetSlots {
		try renderPNG(
			width: px,
			height: px,
			to: iconsetURL.appendingPathComponent(filename)
		) { ctx in
			drawFetchyIcon(
				in: ctx,
				rect: CGRect(x: 0, y: 0, width: px, height: px),
				tokens: tokens,
				framing: .macOS,
				pixelSize: px
			)
		}
	}

	// 3. Chrome Extension icons (tighter ~4% inset, optical small sizes for 16 & 32)
	for px in [16, 32, 48, 128] {
		try renderPNG(
			width: px,
			height: px,
			to: rootURL.appendingPathComponent("extension/icons/icon\(px).png")
		) { ctx in
			drawFetchyIcon(
				in: ctx,
				rect: CGRect(x: 0, y: 0, width: px, height: px),
				tokens: tokens,
				framing: .browserExtension,
				pixelSize: px
			)
		}
	}

	// 4. Docs showcase icon (512x512)
	try renderPNG(
		width: 512,
		height: 512,
		to: rootURL.appendingPathComponent("docs/assets/brand/fetchy-icon-512.png")
	) { ctx in
		drawFetchyIcon(
			in: ctx,
			rect: CGRect(x: 0, y: 0, width: 512, height: 512),
			tokens: tokens,
			framing: .macOS,
			pixelSize: 512
		)
	}

	// 5. DMG Retina & 1x background
	try renderPNG(
		width: 660,
		height: 400,
		to: rootURL.appendingPathComponent("assets/brand/dmg-background@1x.png")
	) { ctx in
		drawDMGBackground(in: ctx, scale: 1.0, tokens: tokens)
	}
	try renderPNG(
		width: 1320,
		height: 800,
		to: rootURL.appendingPathComponent("assets/brand/dmg-background@2x.png")
	) { ctx in
		drawDMGBackground(in: ctx, scale: 2.0, tokens: tokens)
	}

	// 6. Social preview OG card (1200x630)
	try renderPNG(
		width: 1200,
		height: 630,
		to: rootURL.appendingPathComponent("docs/assets/brand/fetchy-og.png")
	) { ctx in
		drawSocialOGCard(in: ctx, tokens: tokens)
	}

	print("Rendered Fetchy brand assets cleanly.")
} catch {
	fputs("render-brand-assets error: \(error)\n", stderr)
	exit(1)
}
