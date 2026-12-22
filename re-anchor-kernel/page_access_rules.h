// Copyright Re:Anchor contributors. Used only on the browser UI thread.
#ifndef ELECTRON_SHELL_BROWSER_PAGE_ACCESS_RULES_H_
#define ELECTRON_SHELL_BROWSER_PAGE_ACCESS_RULES_H_

#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace re2 {
class RE2;
}  // namespace re2

namespace electron {

// Per WebContents: neither the workbench nor the extension relay inherits
// guest rules. A bad snapshot must never silently allow a restricted URL.
class PageAccessRules {
 public:
  static constexpr int kAllow = -1;
  static constexpr int kInvalid = -2;

  PageAccessRules();
  ~PageAccessRules();

  bool Replace(const std::vector<std::string>& patterns);
  int Match(std::string_view url) const;

 private:
  bool valid_ = true;
  std::vector<std::unique_ptr<re2::RE2>> patterns_;
};

}  // namespace electron
#endif  // ELECTRON_SHELL_BROWSER_PAGE_ACCESS_RULES_H_
