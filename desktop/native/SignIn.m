#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#include <node_api.h>

@interface SidebotsSignIn : NSObject <ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, strong) ASWebAuthenticationSession *session;
@property(nonatomic) napi_threadsafe_function reply;
@end

static SidebotsSignIn *active;

@implementation SidebotsSignIn
- (NSWindow *)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
  return NSApp.keyWindow ?: NSApp.mainWindow;
}

- (void)finish:(NSString *)address {
  if (self != active) return;
  napi_threadsafe_function reply = self.reply;
  active = nil;
  napi_call_threadsafe_function(reply, (__bridge_retained void *)address, napi_tsfn_nonblocking);
  napi_release_threadsafe_function(reply, napi_tsfn_release);
}
@end

static void returned(napi_env env, napi_value callback, void *context, void *data) {
  NSString *address = CFBridgingRelease(data);
  if (!env) return;
  napi_value receiver, result;
  napi_get_undefined(env, &receiver);
  if (address) napi_create_string_utf8(env, address.UTF8String, NAPI_AUTO_LENGTH, &result);
  else napi_get_null(env, &result);
  napi_call_function(env, receiver, callback, 1, &result, NULL);
}

static napi_value start(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3], name;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  char url[16384], scheme[512];
  size_t length;
  if (active || count != 3 ||
      napi_get_value_string_utf8(env, args[0], url, sizeof(url), &length) != napi_ok || length >= sizeof(url)-1 ||
      napi_get_value_string_utf8(env, args[1], scheme, sizeof(scheme), &length) != napi_ok || length >= sizeof(scheme)-1) {
    napi_throw_error(env, NULL, "Can't start this sign-in.");
    return NULL;
  }
  napi_create_string_utf8(env, "Sidebots sign-in", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function reply;
  if (napi_create_threadsafe_function(env, args[2], NULL, name, 1, 1, NULL, NULL, NULL, returned, &reply) != napi_ok) {
    napi_throw_error(env, NULL, "Can't receive the sign-in reply.");
    return NULL;
  }
  active = [SidebotsSignIn new];
  active.reply = reply;
  __weak SidebotsSignIn *attempt = active;
  ASWebAuthenticationSessionCallback *callback = [ASWebAuthenticationSessionCallback callbackWithCustomScheme:@(scheme)];
  active.session = [[ASWebAuthenticationSession alloc] initWithURL:[NSURL URLWithString:@(url)] callback:callback
    completionHandler:^(NSURL *address, NSError *error) {
      dispatch_async(dispatch_get_main_queue(), ^{
        BOOL cancelled = [error.domain isEqualToString:ASWebAuthenticationSessionErrorDomain] && error.code == ASWebAuthenticationSessionErrorCodeCanceledLogin;
        [attempt finish:cancelled ? nil : (address.absoluteString ?: @"")];
      });
    }];
  active.session.presentationContextProvider = active;
  if (![active.session start]) [active finish:@""];
  return NULL;
}

static napi_value cancel(napi_env env, napi_callback_info info) {
  [active.session cancel];
  [active finish:nil];
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
    {"start", NULL, start, NULL, NULL, NULL, napi_default, NULL},
    {"cancel", NULL, cancel, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, 2, methods);
  return exports;
}
