#include "page_access_rules.h"
#include <cassert>
#include <string>

int main() {
  electron::PageAccessRules a, b;
  const std::string secret = "https://shop.test/a?x=1#private";
  assert(a.Replace({"^https://shop[.]test/admin", R"([?]x=1#private$)"}));
  assert(a.Match(secret) == 1);
  assert(a.Match("https://shop.test/admin") == 0);
  assert(a.Match("https://shop.test/") == -1);
  assert(b.Match(secret) == -1);
  assert(!a.Replace({"["}));
  assert(a.Match(secret) == -2);
  assert(a.Replace({"(a+)+$"}));
  assert(a.Match(std::string(200000, 'a') + "!") == -1);
  assert(a.Replace({}));
  assert(a.Match(secret) == -1);
}
