import { motion } from 'framer-motion';
import { MapPin, Phone, Mail, Clock, Instagram, Facebook, Twitter } from 'lucide-react';

export default function Contact() {
  return (
    <div className="pt-20 min-h-screen">
      <div className="max-w-5xl mx-auto px-4 py-8">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-10">
          <MapPin className="w-12 h-12 text-brand-500 mx-auto mb-3" />
          <h1 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">Get in Touch</h1>
          <p className="text-zinc-500 dark:text-zinc-400 mt-2">We'd love to hear from you</p>
        </motion.div>

        <div className="grid md:grid-cols-2 gap-6">
          {/* Contact info */}
          <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
            {[
              { icon: MapPin, title: 'Address', text: '4-2-8, Abids Road, Hyderabad, Telangana 500001' },
              { icon: Phone, title: 'Phone', text: '+91 98765 43210' },
              { icon: Mail, title: 'Email', text: 'hello@spicyspoon.in' },
              { icon: Clock, title: 'Hours', text: 'Mon - Sun: 7:00 AM - 11:00 PM' },
            ].map((c, i) => (
              <div key={i} className="flex items-start gap-4 bg-white dark:bg-zinc-900 rounded-xl p-5 border border-zinc-200 dark:border-zinc-800">
                <div className="w-11 h-11 rounded-xl bg-brand-500/10 flex items-center justify-center shrink-0">
                  <c.icon className="w-5 h-5 text-brand-500" />
                </div>
                <div>
                  <p className="font-semibold text-zinc-900 dark:text-white">{c.title}</p>
                  <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{c.text}</p>
                </div>
              </div>
            ))}

            {/* Social */}
            <div className="flex gap-3">
              {[Instagram, Facebook, Twitter].map((Icon, i) => (
                <a key={i} href="#" className="w-11 h-11 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center hover:bg-brand-500 hover:text-white hover:scale-110 transition text-zinc-600 dark:text-zinc-300">
                  <Icon className="w-5 h-5" />
                </a>
              ))}
            </div>
          </motion.div>

          {/* Map */}
          <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} className="rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800 min-h-[400px]">
            <iframe
              title="Restaurant location"
              src="https://www.openstreetmap.org/export/embed.html?bbox=78.4650%2C17.3850%2C78.4850%2C17.3950&layer=mapnik&marker=17.3900%2C78.4750"
              className="w-full h-full min-h-[400px]"
              loading="lazy"
            />
          </motion.div>
        </div>
      </div>
    </div>
  );
}
