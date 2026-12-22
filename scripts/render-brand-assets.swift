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

// MARK: - Icon Renderer ("Sunny Glass Deck")

enum IconFraming {
	case macOS
	case browserExtension
}

func sparklePath(center: CGPoint, radius r: CGFloat) -> CGPath {
	let p = CGMutablePath()
	let k = r * 0.24
	p.move(to: CGPoint(x: center.x, y: center.y - r))
	p.addQuadCurve(to: CGPoint(x: center.x + r, y: center.y), control: CGPoint(x: center.x + k, y: center.y - k))
	p.addQuadCurve(to: CGPoint(x: center.x, y: center.y + r), control: CGPoint(x: center.x + k, y: center.y + k))
	p.addQuadCurve(to: CGPoint(x: center.x - r, y: center.y), control: CGPoint(x: center.x - k, y: center.y + k))
	p.addQuadCurve(to: CGPoint(x: center.x, y: center.y - r), control: CGPoint(x: center.x - k, y: center.y - k))
	p.closeSubpath()
	return p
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

	// 1. Dual-layer Dock elevation shadows beneath the porcelain squircle.
	if framing == .macOS {
		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -18), blur: 32, color: rgba(34, 24, 20, 0.22))
		ctx.addPath(squircle)
		ctx.setFillColor(rgba(255, 253, 249, 1.0))
		ctx.fillPath()
		ctx.restoreGState()

		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 8, color: rgba(34, 24, 20, 0.12))
		ctx.addPath(squircle)
		ctx.setFillColor(rgba(255, 253, 249, 1.0))
		ctx.fillPath()
		ctx.restoreGState()
	}

	// 2. Clipped luminous porcelain tile + soft pastel ambient reflection.
	ctx.saveGState()
	ctx.addPath(squircle)
	ctx.clip()

	let baseGrad = linearGradient([
		(0.0, rgba(255, 255, 255, 1.0)),
		(0.56, rgba(252, 247, 241, 1.0)),
		(1.0, rgba(243, 234, 225, 1.0)),
	])
	ctx.drawLinearGradient(
		baseGrad,
		start: CGPoint(x: master * 0.5, y: squircleRect.minY),
		end: CGPoint(x: master * 0.5, y: squircleRect.maxY),
		options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
	)

	if !isSmall {
		// Soft colored ambient light bleed onto porcelain surface (always r0 = 0!)
		let coralWash = linearGradient([(0.0, rgba(255, 108, 84, 0.16)), (1.0, rgba(255, 108, 84, 0.0))])
		ctx.drawRadialGradient(coralWash, startCenter: CGPoint(x: 512, y: 580), startRadius: 0, endCenter: CGPoint(x: 512, y: 580), endRadius: 380, options: [.drawsAfterEndLocation])

		let skyWash = linearGradient([(0.0, rgba(74, 174, 255, 0.14)), (1.0, rgba(74, 174, 255, 0.0))])
		ctx.drawRadialGradient(skyWash, startCenter: CGPoint(x: 330, y: 410), startRadius: 0, endCenter: CGPoint(x: 330, y: 410), endRadius: 300, options: [.drawsAfterEndLocation])

		let goldWash = linearGradient([(0.0, rgba(255, 198, 66, 0.16)), (1.0, rgba(255, 198, 66, 0.0))])
		ctx.drawRadialGradient(goldWash, startCenter: CGPoint(x: 696, y: 420), startRadius: 0, endCenter: CGPoint(x: 696, y: 420), endRadius: 300, options: [.drawsAfterEndLocation])
	}

	// Transform around icon center for browser extension scaling.
	ctx.saveGState()
	ctx.translateBy(x: master * 0.5, y: master * 0.5)
	ctx.scaleBy(x: contentScale, y: contentScale)
	ctx.translateBy(x: -master * 0.5, y: -master * 0.5)

	// Helper to draw a sculpted luminous glass card in top-left coords.
	func drawGlassCard(
		center: CGPoint,
		width w: CGFloat,
		height h: CGFloat,
		angleDeg: CGFloat,
		radius: CGFloat,
		stops: [(CGFloat, CGColor)],
		shadowColor: CGColor,
		shadowBlur: CGFloat,
		shadowOffsetY: CGFloat,
		drawInside: ((CGContext, CGRect) -> Void)? = nil
	) {
		ctx.saveGState()
		ctx.translateBy(x: center.x, y: center.y)
		ctx.rotate(by: angleDeg * .pi / 180.0)
		let r = CGRect(x: -w * 0.5, y: -h * 0.5, width: w, height: h)
		let p = continuousSquirclePath(in: r, cornerRadius: radius)

		// Colored diffused drop shadow
		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: shadowOffsetY), blur: shadowBlur, color: shadowColor)
		ctx.addPath(p)
		ctx.setFillColor(stops[min(1, stops.count - 1)].1)
		ctx.fillPath()
		ctx.restoreGState()

		// Clipped card body
		ctx.saveGState()
		ctx.addPath(p)
		ctx.clip()
		let g = linearGradient(stops)
		ctx.drawLinearGradient(
			g,
			start: CGPoint(x: -w * 0.30, y: -h * 0.50),
			end: CGPoint(x: w * 0.30, y: h * 0.50),
			options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
		)

		// Luminous top-left studio glass reflection (r0 = 0, zero artifacts)
		let sheen = linearGradient([
			(0.0, rgba(255, 255, 255, 0.38)),
			(0.55, rgba(255, 255, 255, 0.10)),
			(1.0, rgba(255, 255, 255, 0.0)),
		])
		ctx.drawRadialGradient(
			sheen,
			startCenter: CGPoint(x: -w * 0.24, y: -h * 0.34),
			startRadius: 0,
			endCenter: CGPoint(x: -w * 0.24, y: -h * 0.34),
			endRadius: w * 0.85,
			options: [.drawsAfterEndLocation]
		)

		drawInside?(ctx, r)
		ctx.restoreGState()

		// Crisp inner glass rim highlight
		ctx.saveGState()
		ctx.addPath(p)
		ctx.setStrokeColor(rgba(255, 255, 255, isSmall ? 0.42 : 0.56))
		ctx.setLineWidth(isSmall ? 6.0 : 3.5)
		ctx.strokePath()
		ctx.restoreGState()

		ctx.restoreGState()
	}

	// 3. Back-left Sky-Cyan Glass Card (Photos & Media)
	drawGlassCard(
		center: CGPoint(x: isSmall ? 372 : 374, y: isSmall ? 482 : 476),
		width: isSmall ? 336 : 320,
		height: isSmall ? 392 : 376,
		angleDeg: -14.5,
		radius: 66,
		stops: [
			(0.0, rgba(122, 208, 255, 0.96)),
			(0.52, rgba(60, 152, 255, 0.98)),
			(1.0, rgba(40, 110, 242, 1.0)),
		],
		shadowColor: rgba(42, 114, 242, 0.30),
		shadowBlur: isSmall ? 18 : 34,
		shadowOffsetY: isSmall ? -8 : -16
	) { c, r in
		if !isSmall {
			// Crisp glossy gallery sun dot top-left
			c.setFillColor(rgba(255, 255, 255, 0.34))
			c.fillEllipse(in: CGRect(x: r.minX + 46, y: r.minY + 52, width: 46, height: 46))
		}
	}

	// 4. Back-right Mango-Gold Glass Card (Posts, Articles & Collections)
	drawGlassCard(
		center: CGPoint(x: isSmall ? 654 : 652, y: isSmall ? 488 : 482),
		width: isSmall ? 336 : 320,
		height: isSmall ? 392 : 376,
		angleDeg: 14.5,
		radius: 66,
		stops: [
			(0.0, rgba(255, 226, 106, 0.98)),
			(0.52, rgba(255, 174, 52, 0.99)),
			(1.0, rgba(255, 132, 36, 1.0)),
		],
		shadowColor: rgba(242, 132, 24, 0.30),
		shadowBlur: isSmall ? 18 : 34,
		shadowOffsetY: isSmall ? -8 : -16
	) { c, r in
		if !isSmall {
			// Subtle crisp editorial post lines top-right
			c.setFillColor(rgba(255, 255, 255, 0.40))
			let l1 = continuousSquirclePath(in: CGRect(x: r.maxX - 132, y: r.minY + 62, width: 84, height: 18), cornerRadius: 9)
			let l2 = continuousSquirclePath(in: CGRect(x: r.maxX - 108, y: r.minY + 94, width: 60, height: 16), cornerRadius: 8)
			c.addPath(l1)
			c.fillPath()
			c.addPath(l2)
			c.fillPath()
		}
	}

	// 5. Front Hero Coral-to-Berry Glass Card (Video Play + Joyful Save Smile-Tray)
	let heroW: CGFloat = isSmall ? 452 : 422
	let heroH: CGFloat = isSmall ? 464 : 440
	drawGlassCard(
		center: CGPoint(x: 512, y: isSmall ? 548 : 548),
		width: heroW,
		height: heroH,
		angleDeg: 2.2,
		radius: isSmall ? 96 : 88,
		stops: [
			(0.0, rgba(255, 134, 92, 1.0)),
			(0.48, rgba(255, 82, 72, 1.0)),
			(1.0, rgba(232, 44, 92, 1.0)),
		],
		shadowColor: rgba(232, 54, 72, 0.42),
		shadowBlur: isSmall ? 24 : 44,
		shadowOffsetY: isSmall ? -12 : -22
	) { c, r in
		// Warm amber bounce light at bottom of coral card (r0 = 0!)
		let warmBounce = linearGradient([
			(0.0, rgba(255, 214, 142, 0.34)),
			(1.0, rgba(255, 214, 142, 0.0)),
		])
		c.drawRadialGradient(
			warmBounce,
			startCenter: CGPoint(x: 24, y: r.height * 0.36),
			startRadius: 0,
			endCenter: CGPoint(x: 24, y: r.height * 0.36),
			endRadius: 230,
			options: [.drawsAfterEndLocation]
		)

		// Optically centered carved white Play Prism
		let playScale: CGFloat = isSmall ? 1.16 : 1.0
		let playPath = playPrismPath(
			centerX: 12 * playScale,
			centerY: -26,
			width: 174 * playScale,
			height: 194 * playScale,
			cornerRadius: 28 * playScale
		)
		c.saveGState()
		c.setShadow(offset: CGSize(width: 0, height: isSmall ? -6 : -10), blur: isSmall ? 12 : 20, color: rgba(164, 22, 44, 0.36))
		c.addPath(playPath)
		c.setFillColor(rgba(255, 255, 255, 1.0))
		c.fillPath()
		c.restoreGState()

		c.saveGState()
		c.addPath(playPath)
		c.clip()
		let ivoryGrad = linearGradient([
			(0.0, rgba(255, 255, 255, 1.0)),
			(1.0, rgba(255, 244, 240, 1.0)),
		])
		c.drawLinearGradient(ivoryGrad, start: CGPoint(x: 0, y: -125), end: CGPoint(x: 0, y: 75), options: [])
		c.restoreGState()

		// Playful gently-curved "Save Tray / Smile" arc beneath the play prism!
		let smile = CGMutablePath()
		let arcW: CGFloat = isSmall ? 96 : 94
		let arcY: CGFloat = isSmall ? 126 : 122
		let arcDip: CGFloat = isSmall ? 162 : 156
		smile.move(to: CGPoint(x: -arcW, y: arcY))
		smile.addQuadCurve(to: CGPoint(x: arcW, y: arcY), control: CGPoint(x: 0, y: arcDip))
		c.saveGState()
		c.addPath(smile)
		c.setLineCap(.round)
		c.setLineWidth(isSmall ? 30 : 25)
		c.setStrokeColor(rgba(255, 255, 255, 0.94))
		c.setShadow(offset: CGSize(width: 0, height: -5), blur: 12, color: rgba(160, 20, 44, 0.28))
		c.strokePath()
		c.restoreGState()
	}

	// 6. Floating glossy 4-point sparkle top-right (adds crisp joyful energy)
	if !isSmall {
		let sp = sparklePath(center: CGPoint(x: 752, y: 256), radius: 34)
		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 12, color: rgba(255, 158, 48, 0.42))
		ctx.addPath(sp)
		ctx.setFillColor(rgba(255, 255, 255, 0.98))
		ctx.fillPath()
		ctx.restoreGState()
	}

	ctx.restoreGState() // end contentScale transform

	// Crisp white inner rim of porcelain tile
	ctx.addPath(squircle)
	ctx.setStrokeColor(rgba(255, 255, 255, 0.92))
	ctx.setLineWidth(isSmall ? 6.0 : 4.0)
	ctx.strokePath()

	ctx.restoreGState() // end squircle clip

	// Subtle 1.5px hairline outline so the bright porcelain tile separates cleanly on light backgrounds
	ctx.addPath(squircle)
	ctx.setStrokeColor(rgba(36, 26, 22, 0.09))
	ctx.setLineWidth(isSmall ? 4.0 : 2.0)
	ctx.strokePath()

	ctx.restoreGState()
}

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
