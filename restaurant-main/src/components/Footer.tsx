import { Link } from 'react-router-dom';
import { UtensilsCrossed, Instagram, Facebook, Twitter, MapPin, Phone, Mail } from 'lucide-react';

export default function Footer() {
  return (
    <footer className="bg-zinc-950 text-zinc-400 mt-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          <div>
            <div className="flex items-center gap-2 mb-4">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center">
                <UtensilsCrossed className="w-6 h-6 text-white" />
              </div>
              <div>
                <p className="font-display text-lg font-bold tracking-wide bg-gradient-to-r from-brand-200 via-brand-300 to-brand-400 bg-clip-text text-transparent">Unitech Restaurant</p>
                <p className="text-[10px] text-brand-400 tracking-wider uppercase">South Indian Kitchen</p>
              </div>
            </div>
            <p className="text-sm leading-relaxed">
              Authentic South Indian flavors crafted with tradition and love. Scan, order, and enjoy.
            </p>
            <div className="flex gap-3 mt-4">
              {[Instagram, Facebook, Twitter].map((Icon, i) => (
                <a
                  key={i}
                  href="#"
                  className="w-9 h-9 rounded-lg bg-zinc-900 hover:bg-brand-500 transition flex items-center justify-center"
                >
                  <Icon className="w-4 h-4" />
                </a>
              ))}
            </div>
          </div>

          <div>
            <h4 className="text-white font-semibold mb-4 text-sm uppercase tracking-wider">Explore</h4>
            <ul className="space-y-2 text-sm">
              <li><Link to="/" className="hover:text-brand-400 transition">Home</Link></li>
              <li><Link to="/menu" className="hover:text-brand-400 transition">Menu</Link></li>
              <li><Link to="/about" className="hover:text-brand-400 transition">About Us</Link></li>
              <li><Link to="/help" className="hover:text-brand-400 transition">Help</Link></li>
              <li><Link to="/contact" className="hover:text-brand-400 transition">Contact</Link></li>
            </ul>
          </div>

          <div>
            <h4 className="text-white font-semibold mb-4 text-sm uppercase tracking-wider">Dashboards</h4>
            <ul className="space-y-2 text-sm">
              <li><Link to="/tables" className="hover:text-brand-400 transition">Table Status</Link></li>
              <li><Link to="/chef" className="hover:text-brand-400 transition">Chef Dashboard</Link></li>
              <li><Link to="/admin" className="hover:text-brand-400 transition">Admin Panel</Link></li>
            </ul>
          </div>

          <div>
            <h4 className="text-white font-semibold mb-4 text-sm uppercase tracking-wider">Reach Us</h4>
            <ul className="space-y-3 text-sm">
              <li className="flex items-start gap-2">
                <MapPin className="w-4 h-4 mt-0.5 text-brand-400 shrink-0" />
                <span>4-109, Kankipadu, Vijayawada</span>
              </li>
              <li className="flex items-center gap-2">
                <Phone className="w-4 h-4 text-brand-400 shrink-0" />
                <span>+91 81431 08469</span>
              </li>
              <li className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-brand-400 shrink-0" />
                <span>unitechsolutions@gmail.com</span>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-t border-zinc-800 mt-10 pt-6 flex flex-col sm:flex-row justify-between items-center gap-3 text-xs text-zinc-500">
          <p>© 2026 Unitech Restaurant. All rights reserved.</p>
          <p>Crafted with passion for South Indian cuisine.</p>
        </div>
      </div>
    </footer>
  );
}