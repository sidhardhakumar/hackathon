import { motion } from 'framer-motion';
import { Award, Eye, Heart, Star, UtensilsCrossed } from 'lucide-react';

const chefs = [
  { name: 'Chef Ramesh Iyer', role: 'Head Chef', specialty: 'Biryani & Curries', avatar: 'RI' },
  { name: 'Chef Lakshmi Devi', role: 'Pastry Chef', specialty: 'Desserts', avatar: 'LD' },
  { name: 'Chef Suresh Nair', role: 'Sous Chef', specialty: 'Dosa & Breakfast', avatar: 'SN' },
];

const awards = [
  { year: '2024', title: 'Best South Indian Restaurant', org: 'Hyderabad Food Awards' },
  { year: '2023', title: 'Excellence in Authentic Cuisine', org: 'Telangana Tourism' },
  { year: '2022', title: 'Top QR-Ordering Experience', org: 'TechTable Awards' },
  { year: '2021', title: 'Best Filter Coffee', org: 'South Indian Food Guild' },
];

const gallery = [
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
  'https://images.pexels.com/photos/14574184/pexels-photo-14574184.jpeg?auto=compress&cs=tinysrgb&w=600',
];

export default function About() {
  return (
    <div className="pt-20">
      {/* Hero */}
      <section className="relative py-20 overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-brand-500/10 to-amber-500/10" />
        <div className="relative max-w-4xl mx-auto px-4 text-center">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-500/10 text-brand-500 text-sm font-medium mb-4">
              <UtensilsCrossed className="w-4 h-4" /> Our Story
            </span>
            <h1 className="font-display text-4xl sm:text-5xl font-bold text-zinc-900 dark:text-white mb-4">
              A Legacy of <span className="gradient-text">South Indian</span> Flavors
            </h1>
            <p className="text-lg text-zinc-600 dark:text-zinc-300">
              Since 2015, Multy-Speciality Restaurant has been serving authentic South Indian cuisine with a modern twist —
              blending grandmother's recipes with smart technology.
            </p>
          </motion.div>
        </div>
      </section>

      {/* Vision & Mission */}
      <section className="py-16">
        <div className="max-w-5xl mx-auto px-4 grid md:grid-cols-2 gap-6">
          {[
            { icon: Eye, title: 'Our Vision', text: 'To be the most loved South Indian dining experience, where tradition meets innovation in every meal.' },
            { icon: Heart, title: 'Our Mission', text: 'To serve authentic, high-quality South Indian food with warmth, speed, and a touch of technology.' },
          ].map((v, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 30 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              className="bg-white dark:bg-zinc-900 rounded-2xl p-8 border border-zinc-200 dark:border-zinc-800"
            >
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center mb-4">
                <v.icon className="w-7 h-7 text-white" />
              </div>
              <h3 className="font-display text-2xl font-bold text-zinc-900 dark:text-white mb-3">{v.title}</h3>
              <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">{v.text}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* Chefs */}
      <section className="py-16 bg-zinc-50 dark:bg-zinc-950/50">
        <div className="max-w-5xl mx-auto px-4">
          <motion.div initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} className="text-center mb-10">
            <h2 className="font-display text-3xl font-bold text-zinc-900 dark:text-white mb-2">Meet Our Chefs</h2>
            <p className="text-zinc-500 dark:text-zinc-400">The masters behind every dish</p>
          </motion.div>
          <div className="grid sm:grid-cols-3 gap-6">
            {chefs.map((c, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 30 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.1 }}
                className="bg-white dark:bg-zinc-900 rounded-2xl p-6 text-center border border-zinc-200 dark:border-zinc-800"
              >
                <div className="w-20 h-20 rounded-full bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center text-white text-2xl font-bold mx-auto mb-4">
                  {c.avatar}
                </div>
                <h3 className="font-semibold text-zinc-900 dark:text-white">{c.name}</h3>
                <p className="text-sm text-brand-500">{c.role}</p>
                <p className="text-xs text-zinc-400 mt-1">Specialty: {c.specialty}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Awards */}
      <section className="py-16">
        <div className="max-w-4xl mx-auto px-4">
          <motion.div initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} className="text-center mb-10">
            <Award className="w-12 h-12 text-amber-400 mx-auto mb-3" />
            <h2 className="font-display text-3xl font-bold text-zinc-900 dark:text-white">Awards & Recognition</h2>
          </motion.div>
          <div className="space-y-3">
            {awards.map((a, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, x: -20 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.05 }}
                className="flex items-center gap-4 bg-white dark:bg-zinc-900 rounded-xl p-4 border border-zinc-200 dark:border-zinc-800"
              >
                <span className="text-2xl font-bold text-brand-500 w-16">{a.year}</span>
                <div className="flex-1">
                  <p className="font-semibold text-zinc-900 dark:text-white">{a.title}</p>
                  <p className="text-sm text-zinc-400">{a.org}</p>
                </div>
                <Star className="w-5 h-5 text-amber-400 fill-amber-400" />
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Gallery */}
      <section className="py-16 bg-zinc-50 dark:bg-zinc-950/50">
        <div className="max-w-5xl mx-auto px-4">
          <motion.h2 initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }}
            className="font-display text-3xl font-bold text-zinc-900 dark:text-white text-center mb-10">
            Gallery
          </motion.h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {gallery.map((img, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, scale: 0.9 }}
                whileInView={{ opacity: 1, scale: 1 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.05 }}
                className="aspect-square rounded-xl overflow-hidden group cursor-pointer"
              >
                <img src={img} alt="Gallery" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" />
              </motion.div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
