// Copyright Re:Anchor contributors.
#include "page_access_rules.h"

#include <utility>

#include "re2/re2.h"

namespace electron {

PageAccessRules::PageAccessRules() = default;
PageAccessRules::~PageAccessRules() = default;

bool PageAccessRules::Replace(const std::vector<std::string>& patterns) {
  std::vector<std::unique_ptr<re2::RE2>> next;
  re2::RE2::Options options;
  options.set_log_errors(false);
  for (const auto& pattern : patterns) {
    auto re = std::make_unique<re2::RE2>(pattern, options);
    if (pattern.empty() || !re->ok()) {
      valid_ = false;
      return false;
    }
    next.push_back(std::move(re));
  }
  patterns_ = std::move(next);
  valid_ = true;
  return true;
}

int PageAccessRules::Match(std::string_view url) const {
  if (!valid_)
    return kInvalid;
  int index = 0;
  for (const auto& re : patterns_) {
    if (re2::RE2::PartialMatch(url, *re))
      return index;
    ++index;
  }
  return kAllow;
}

}  // namespace electron
