import 'dart:io' show Platform;

/// The store platform of this device, as OpenFiliate names it.
String currentPlatform() => Platform.isAndroid ? 'android' : 'ios';
