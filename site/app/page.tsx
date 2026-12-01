import { Nav } from "./ui/Nav";
import { Agents, BuiltFor, ClosingCta, Faq, Footer, Hero, Highlight, HowItWorks, Products, Stats, WarnVsEnforce } from "./ui/sections";

export default function Home() {
  return (
    <>
      <a href="#product" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded focus:bg-gold focus:px-3 focus:py-2 focus:text-ink">Skip to content</a>
      <Nav />
      <main>
        <Hero />
        <BuiltFor />
        <Highlight />
        <Products />
        <HowItWorks />
        <Stats />
        <Agents />
        <WarnVsEnforce />
        <Faq />
        <ClosingCta />
      </main>
      <Footer />
    </>
  );
}
