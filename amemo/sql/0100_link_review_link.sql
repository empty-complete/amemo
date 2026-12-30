-- The review that stands behind a link (link_review.review_classes): asked for each link of the page of a
-- record. The table had indexes of the proposal and of the staged rows only, so the question for one link
-- read every review ever made.
CREATE INDEX link_review_link ON link_review (link_id) WHERE link_id IS NOT NULL;
