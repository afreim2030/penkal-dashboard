import {
  BarChart3,
  Bell,
  CirclePause,
  DollarSign,
  FileBarChart,
  Import,
  LayoutDashboard,
  Link2,
  ListTodo,
  type LucideIcon,
  Megaphone,
  Package,
  Settings,
  ShoppingCart,
  Sparkles,
  Trash2,
  Truck,
  Warehouse,
} from "lucide-react";

export type NavBadge = "new" | "soon";

export interface NavSubItem {
  id: string;
  title: string;
  url: string;
  icon?: LucideIcon;
  badge?: NavBadge;
  disabled?: boolean;
  newTab?: boolean;
}

interface NavItemBase {
  id: string;
  title: string;
  icon?: LucideIcon;
  badge?: NavBadge;
  disabled?: boolean;
  newTab?: boolean;
}

export interface NavMainLinkItem extends NavItemBase {
  url: string;
  subItems?: never;
}

export interface NavMainParentItem extends NavItemBase {
  subItems: NavSubItem[];
}

export type NavMainItem = NavMainLinkItem | NavMainParentItem;

export interface NavGroup {
  id: number;
  label?: string;
  items: NavMainItem[];
}

export const sidebarItems: NavGroup[] = [
  {
    id: 1,
    label: "Mercado Livre",
    items: [
      {
        id: "dashboard",
        title: "Dashboard",
        url: "/dashboard/default",
        icon: LayoutDashboard,
      },
      { id: "daily-skill", title: "Gestão Diária", url: "/dashboard/gestao-diaria", icon: Sparkles },
      {
        id: "ml-integration",
        title: "Integração Mercado Livre",
        url: "/dashboard/integracao-mercadolivre",
        icon: Link2,
      },
      {
        id: "performance",
        title: "Performance",
        url: "/dashboard/performance",
        icon: BarChart3,
      },
      {
        id: "sales",
        title: "Vendas",
        url: "/dashboard/vendas",
        icon: ShoppingCart,
      },
      {
        id: "products",
        title: "Produtos",
        url: "/dashboard/produtos",
        icon: Package,
      },
      {
        id: "abcde-curve",
        title: "Curva ABCDE",
        url: "/dashboard/curva-abcde",
        icon: BarChart3,
      },
      {
        id: "historical-ranking",
        title: "Histórico x Atual",
        url: "/dashboard/historico-curvas",
        icon: BarChart3,
      },
      {
        id: "profit",
        title: "Lucro por SKU",
        url: "/dashboard/lucro",
        icon: DollarSign,
      },
      {
        id: "full-inventory",
        title: "Estoque FULL",
        url: "/dashboard/estoque-full",
        icon: Warehouse,
      },
      { id: "full-replenishment", title: "Reposição FULL", url: "/dashboard/reposicao-full", icon: Warehouse },
      {
        id: "full-inbounds",
        title: "Envios FULL",
        url: "/dashboard/envios-full",
        icon: Truck,
      },
      {
        id: "ads",
        title: "Publicidade",
        url: "/dashboard/publicidade",
        icon: Megaphone,
      },
      {
        id: "alerts",
        title: "Alertas",
        url: "/dashboard/alertas",
        icon: Bell,
      },
      {
        id: "inactive-listings",
        title: "Anúncios pausados",
        url: "/dashboard/anuncios-pausados",
        icon: CirclePause,
      },
      {
        id: "deleted-listings",
        title: "Anúncios excluídos",
        url: "/dashboard/anuncios-excluidos",
        icon: Trash2,
      },
      {
        id: "ai",
        title: "IA",
        url: "/dashboard/ia",
        icon: Sparkles,
      },
    ],
  },
  {
    id: 2,
    label: "Operação",
    items: [
      {
        id: "tasks",
        title: "Tarefas",
        url: "/dashboard/tarefas",
        icon: ListTodo,
      },
      {
        id: "sales-reports",
        title: "Relatórios de vendas",
        url: "/dashboard/relatorios-vendas",
        icon: FileBarChart,
      },
      {
        id: "identifier-links",
        title: "Vínculos pendentes",
        url: "/dashboard/vinculos",
        icon: Link2,
      },
      {
        id: "import-data",
        title: "Importar Dados",
        url: "/importar-dados",
        icon: Import,
      },
      {
        id: "settings",
        title: "Configurações",
        url: "/dashboard/configuracoes",
        icon: Settings,
      },
    ],
  },
];
