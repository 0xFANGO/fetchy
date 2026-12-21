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

// MARK: - Icon Renderer ("Vermilion Archival Bookmark" — Apple-Minimalist Lacquer & Ivory)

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

	// 1. Dual-layer Apple HIG Dock elevation shadows beneath the vermilion squircle.
	if framing == .macOS {
		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -18), blur: 34, color: rgba(110, 22, 12, 0.28))
		ctx.addPath(squircle)
		ctx.setFillColor(cgColor(tokens.palette.vermilion.body))
		ctx.fillPath()
		ctx.restoreGState()

		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 8, color: rgba(40, 12, 8, 0.16))
		ctx.addPath(squircle)
		ctx.setFillColor(cgColor(tokens.palette.vermilion.body))
		ctx.fillPath()
		ctx.restoreGState()
	}

	// 2. Clipped luminous vermilion studio lacquer tile.
	ctx.saveGState()
	ctx.addPath(squircle)
	ctx.clip()

	let lacquerGrad = linearGradient([
		(0.0, cgColor(tokens.palette.vermilion.specular)),
		(0.48, cgColor(tokens.palette.vermilion.body)),
		(1.0, cgColor(tokens.palette.vermilion.fold)),
	])
	ctx.drawLinearGradient(
		lacquerGrad,
		start: CGPoint(x: master * 0.5, y: squircleRect.minY),
		end: CGPoint(x: master * 0.5, y: squircleRect.maxY),
		options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
	)

	if !isSmall {
		// Overhead soft studio key light (r0 = 0, zero banding/artifacts)
		let topKeyLight = linearGradient([
			(0.0, rgba(255, 222, 196, 0.34)),
			(0.55, rgba(255, 168, 130, 0.08)),
			(1.0, rgba(255, 168, 130, 0.0)),
		])
		ctx.drawRadialGradient(
			topKeyLight,
			startCenter: CGPoint(x: master * 0.5, y: squircleRect.minY + 40),
			startRadius: 0,
			endCenter: CGPoint(x: master * 0.5, y: squircleRect.minY + 120),
			endRadius: 560,
			options: [.drawsAfterEndLocation]
		)

		// Deep subtle lower edge vignette for sculptural roundness
		let bottomDepth = linearGradient([
			(0.0, rgba(96, 14, 10, 0.0)),
			(1.0, rgba(96, 14, 10, 0.22)),
		])
		ctx.drawLinearGradient(
			bottomDepth,
			start: CGPoint(x: master * 0.5, y: squircleRect.maxY - 220),
			end: CGPoint(x: master * 0.5, y: squircleRect.maxY),
			options: []
		)
	}

	// Transform around icon center for optical scaling & extension framing.
	ctx.saveGState()
	ctx.translateBy(x: master * 0.5, y: master * 0.5)
	let opticalBoost: CGFloat = isSmall ? 1.07 : 1.0
	ctx.scaleBy(x: contentScale * opticalBoost, y: contentScale * opticalBoost)
	ctx.translateBy(x: -master * 0.5, y: -master * 0.5)

	// 3. Single Hero Mark: Sculpted Frosted-Ivory Archival Bookmark Ribbon
	let rib = spec.ribbon
	let ribRect = CGRect(x: rib.x, y: rib.y, width: rib.width, height: rib.height)
	let ribPath = ribbonPath(
		rect: ribRect,
		notchDepth: CGFloat(rib.notchDepth),
		topRadius: CGFloat(rib.topCornerRadius),
		notchRadius: CGFloat(rib.notchCornerRadius)
	)

	// Warm crimson elevation shadow beneath ivory bookmark
	ctx.saveGState()
	ctx.setShadow(
		offset: CGSize(width: 0, height: isSmall ? -10 : -20),
		blur: isSmall ? 18 : 38,
		color: rgba(112, 18, 12, 0.44)
	)
	ctx.addPath(ribPath)
	ctx.setFillColor(cgColor(tokens.palette.ivory.top))
	ctx.fillPath()
	ctx.restoreGState()

	// Contact shadow for razor-sharp edge separation
	if !isSmall {
		ctx.saveGState()
		ctx.setShadow(
			offset: CGSize(width: 0, height: -4),
			blur: 8,
			color: rgba(96, 16, 10, 0.24)
		)
		ctx.addPath(ribPath)
		ctx.setFillColor(cgColor(tokens.palette.ivory.top))
		ctx.fillPath()
		ctx.restoreGState()
	}

	// Clipped ivory porcelain gradient fill
	ctx.saveGState()
	ctx.addPath(ribPath)
	ctx.clip()
	let ivoryGrad = linearGradient([
		(0.0, cgColor(tokens.palette.ivory.top)),
		(0.65, rgba(253, 248, 243, 1.0)),
		(1.0, cgColor(tokens.palette.ivory.bottom)),
	])
	ctx.drawLinearGradient(
		ivoryGrad,
		start: CGPoint(x: master * 0.5, y: ribRect.minY),
		end: CGPoint(x: master * 0.5, y: ribRect.maxY),
		options: []
	)
	ctx.restoreGState()

	// Subtle top-edge white rim highlight on the sculpted bookmark
	ctx.saveGState()
	ctx.addPath(ribPath)
	ctx.setStrokeColor(rgba(255, 255, 255, isSmall ? 0.55 : 0.85))
	ctx.setLineWidth(isSmall ? 5.0 : 3.0)
	ctx.strokePath()
	ctx.restoreGState()

	// 4. Precision-Carved Vermilion Play Prism inside the Bookmark
	let play = spec.play
	let playScale: CGFloat = isSmall ? CGFloat(play.smallScale) : 1.0
	let playPath = playPrismPath(
		centerX: master * 0.5 + CGFloat(play.opticalOffsetX) * playScale,
		centerY: CGFloat(play.centerY),
		width: CGFloat(play.width) * playScale,
		height: CGFloat(play.height) * playScale,
		cornerRadius: CGFloat(play.cornerRadius) * playScale
	)

	// Subtle engraved inner glow / crisp vermilion gradient fill
	ctx.saveGState()
	ctx.addPath(playPath)
	ctx.clip()
	let playGrad = linearGradient([
		(0.0, cgColor(tokens.palette.vermilion.specular)),
		(0.55, cgColor(tokens.palette.vermilion.body)),
		(1.0, cgColor(tokens.palette.vermilion.fold)),
	])
	ctx.drawLinearGradient(
		playGrad,
		start: CGPoint(x: master * 0.5, y: CGFloat(play.centerY) - CGFloat(play.height) * 0.55),
		end: CGPoint(x: master * 0.5, y: CGFloat(play.centerY) + CGFloat(play.height) * 0.55),
		options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
	)
	ctx.restoreGState()

	// Subtle recessed inner top shadow on the carved play glyph (large sizes only)
	if !isSmall {
		ctx.saveGState()
		ctx.addPath(playPath)
		ctx.clip()
		ctx.setStrokeColor(rgba(120, 20, 14, 0.22))
		ctx.setLineWidth(4.0)
		ctx.addPath(playPath)
		ctx.strokePath()
		ctx.restoreGState()
	}

	ctx.restoreGState() // end contentScale transform

	// Crisp specular top-rim highlight inside the vermilion squircle
	ctx.saveGState()
	ctx.addPath(squircle)
	ctx.setStrokeColor(rgba(255, 255, 255, isSmall ? 0.24 : 0.28))
	ctx.setLineWidth(isSmall ? 6.0 : 4.0)
	ctx.strokePath()
	ctx.restoreGState()

	ctx.restoreGState() // end squircle clip

	// Ultra-subtle hairline perimeter so the tile edge stays crisp against any Dock wallpaper
	ctx.addPath(squircle)
	ctx.setStrokeColor(rgba(96, 16, 12, 0.16))
	ctx.setLineWidth(isSmall ? 3.0 : 1.5)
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
