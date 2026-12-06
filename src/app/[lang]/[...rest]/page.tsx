import { notFound } from "next/navigation";

/** Any URL under a language prefix that no other route claims: show that language's 404 page. */
export default function UnknownPage() {
  notFound();
}
