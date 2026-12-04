// Configuração PÚBLICA. A chave "anon" sozinha não enxerga nada: quem decide é o login + as regras do banco.
window.APP_CONFIG = {
  SUPABASE_URL: "https://zmgbtmjjvuxmmyboijru.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_-jixY6wZiSmyfuH_NZhwhg_Y3tZKcBY",

  // Endereço oficial do painel (atrás do proxy reverso da empresa).
  HOST_OFICIAL: "radio.lojaodobras.com.br",
  // Endereços em que a tela mostra o login. Só vale quando BLOQUEAR_OUTROS_HOSTS = true.
  HOSTS_PERMITIDOS: ["radio.lojaodobras.com.br", "localhost", "127.0.0.1"],
  // Deixe false até o proxy estar no ar. Com true, quem abrir por outro endereço (ex.: github.io) vê só "use o endereço oficial".
  BLOQUEAR_OUTROS_HOSTS: false
};
