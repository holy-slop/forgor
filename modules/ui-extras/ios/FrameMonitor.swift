import QuartzCore
import UIKit

/// Main-thread frame pacing via CADisplayLink. Measurement only, not product UI.
/// A "hitch" is a frame interval longer than 1.5x the display's frame duration.
final class FrameMonitor: NSObject {
  static let shared = FrameMonitor()

  private var link: CADisplayLink?
  private let lock = NSLock()
  private var lastTimestamp: CFTimeInterval = 0
  private var windowStart: CFTimeInterval = CACurrentMediaTime()
  private var frames = 0
  private var hitches = 0
  private var hitchMs: Double = 0
  private var worstFrameMs: Double = 0

  func start() {
    DispatchQueue.main.async {
      guard self.link == nil else { return }
      let link = CADisplayLink(target: self, selector: #selector(self.tick(_:)))
      link.add(to: .main, forMode: .common)
      self.link = link
      self.lock.lock()
      self.lastTimestamp = 0
      self.windowStart = CACurrentMediaTime()
      self.lock.unlock()
    }
  }

  func stop() {
    DispatchQueue.main.async {
      self.link?.invalidate()
      self.link = nil
    }
  }

  @objc private func tick(_ link: CADisplayLink) {
    lock.lock()
    defer { lock.unlock() }
    let frameMs = max((link.targetTimestamp - link.timestamp) * 1000, 1)
    if lastTimestamp > 0 {
      let dt = (link.timestamp - lastTimestamp) * 1000
      worstFrameMs = max(worstFrameMs, dt)
      if dt > frameMs * 1.5 {
        hitches += 1
        hitchMs += dt - frameMs
      }
    }
    frames += 1
    lastTimestamp = link.timestamp
  }

  /// Returns stats since the previous snapshot and starts a new window.
  func snapshot() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let now = CACurrentMediaTime()
    let seconds = max(now - windowStart, 0.001)
    let result: [String: Any] = [
      "fps": Double(frames) / seconds,
      "hitches": hitches,
      "hitchMs": hitchMs,
      "worstFrameMs": worstFrameMs,
      "seconds": seconds,
      "maxFps": UIScreen.main.maximumFramesPerSecond,
    ]
    frames = 0
    hitches = 0
    hitchMs = 0
    worstFrameMs = 0
    windowStart = now
    return result
  }
}
