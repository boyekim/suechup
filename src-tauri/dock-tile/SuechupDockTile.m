#import <AppKit/AppKit.h>

// The Dock hosts this plug-in while Suechup is closed. Match set_dock_icon in lib.rs.
@interface SuechupDockTile : NSObject <NSDockTilePlugIn>
@end

@implementation SuechupDockTile
- (void)setDockTile:(NSDockTile *)tile {
    if (!tile) return;
    if (@available(macOS 26.0, *)) {
        NSBundle *bundle = [NSBundle bundleForClass:[SuechupDockTile class]];
        NSURL *url = [bundle URLForResource:@"icon" withExtension:@"png"];
        if (!url) return;
        NSImage *image = [[NSImage alloc] initWithContentsOfURL:url];
        if (!image) return;

        NSImageView *view = [NSImageView imageViewWithImage:image];
        [view setFrameSize:tile.size];
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        tile.contentView = view;
        [tile display];
    }
}
@end
