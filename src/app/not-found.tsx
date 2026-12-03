import Link from "next/link";
import Logo from "./Logo";

export default function NotFound() {
  return (
    <div className="panel narrow empty">
      <Logo size={72} />
      <h1>Page not found</h1>
      <p className="muted">That page doesn&apos;t exist, or it&apos;s only for signed-in people.</p>
      <p><Link href="/">Back to all deals</Link></p>
    </div>
  );
}
