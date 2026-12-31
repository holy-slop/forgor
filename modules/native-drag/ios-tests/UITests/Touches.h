#import <XCTest/XCTest.h>

// For a touch while something still scrolls. XCTest's own gestures wait until nothing moves any more.
// Both tell why they failed, or nil.

NSString *_Nullable fling(CGPoint start, CGPoint end);
/// For a moment, in the window.
NSString *_Nullable touchAt(CGPoint point);
