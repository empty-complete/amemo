// The document types of amemo/places.py (literature 6.2). A file of such a type is never copied without a press: in the
// capture field it is a source from the start, and its bytes go by the way of a file without a path (literature 6.9).
const DOCUMENT = /\.(pdf|djvu|epub|docx?|rtf|odt|xls[xm]?|ods|pptx?|odp)$/i;
export const isDocument = (name: string) => DOCUMENT.test(name);
