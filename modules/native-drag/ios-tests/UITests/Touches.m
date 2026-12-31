#import "Touches.h"

// Private parts of XCTest, as WebDriverAgent uses them.
@protocol PointerPath
- (id)initForTouchAtPoint:(CGPoint)point offset:(NSTimeInterval)offset;
- (void)moveToPoint:(CGPoint)point atOffset:(NSTimeInterval)offset;
- (void)liftUpAtOffset:(NSTimeInterval)offset;
@end

@protocol EventRecord
- (id)initWithName:(NSString *)name;
- (void)addPointerEventPath:(id)path;
- (BOOL)synthesizeWithError:(NSError **)error;
@end

static id<PointerPath> pathFrom(CGPoint point) {
  return [(id<PointerPath>)[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:point offset:0];
}

static NSString *send(id<PointerPath> path) {
  id<EventRecord> record = [(id<EventRecord>)[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"Touch"];
  if (!path || !record) return @"XCTest has no such events";
  [record addPointerEventPath:path];
  NSError *error;
  return [record synthesizeWithError:&error] ? nil : error.description ?: @"not sent";
}

NSString *fling(CGPoint start, CGPoint end) {
  const int steps = 12;
  id<PointerPath> path = pathFrom(start);
  for (int i = 1; i <= steps; i++) {
    CGFloat part = (CGFloat)i / steps;
    [path moveToPoint:CGPointMake(start.x + (end.x - start.x) * part, start.y + (end.y - start.y) * part) atOffset:0.2 * part];
  }
  [path liftUpAtOffset:0.205];
  return send(path);
}

NSString *touchAt(CGPoint point) {
  id<PointerPath> path = pathFrom(point);
  [path liftUpAtOffset:0.06];
  return send(path);
}
