import samples from "./hashtagSamples.json";
import { hashtagsOf } from "./tokens";

// the same list amemo/drafts.py hashtags() is tested on (tests/test_tag_pool.py): one text, the same tags
test.each(samples.samples)("hashtagsOf reads the tags the service reads: %j", ({ text, tags }) => {
  expect(hashtagsOf(text)).toEqual(tags);
});
