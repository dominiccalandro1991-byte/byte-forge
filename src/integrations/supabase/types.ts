export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "14.18";
  };
  public: {
    Tables: {
      profiles: {
        Row: {
          user_id: string;
          email: string | null;
          starter_grant_claimed: boolean;
          starter_grant_tokens: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          email?: string | null;
          starter_grant_claimed?: boolean;
          starter_grant_tokens?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          email?: string | null;
          starter_grant_claimed?: boolean;
          starter_grant_tokens?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      engine_runs: {
        Row: {
          created_at: string;
          engine_id: string;
          id: string;
          prompt: string;
          result: string | null;
          tokens_spent: number;
          manual_hours_saved: number;
          api_dollars_saved: number;
          scheduled_run_id: string | null;
          user_id: string;
        };
        Insert: {
          created_at?: string;
          engine_id: string;
          id?: string;
          prompt: string;
          result?: string | null;
          tokens_spent?: number;
          manual_hours_saved?: number;
          api_dollars_saved?: number;
          scheduled_run_id?: string | null;
          user_id: string;
        };
        Update: {
          created_at?: string;
          engine_id?: string;
          id?: string;
          prompt?: string;
          result?: string | null;
          tokens_spent?: number;
          manual_hours_saved?: number;
          api_dollars_saved?: number;
          scheduled_run_id?: string | null;
          user_id?: string;
        };
        Relationships: [];
      };
      orders: {
        Row: {
          amount_cents: number;
          created_at: string;
          id: string;
          pack_id: string;
          provider_ref: string | null;
          status: string;
          tokens: number;
          user_id: string;
        };
        Insert: {
          amount_cents: number;
          created_at?: string;
          id?: string;
          pack_id: string;
          provider_ref?: string | null;
          status?: string;
          tokens: number;
          user_id: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          id?: string;
          pack_id?: string;
          provider_ref?: string | null;
          status?: string;
          tokens?: number;
          user_id?: string;
        };
        Relationships: [];
      };
      stripe_events: {
        Row: {
          event_id: string;
          event_type: string;
          user_id: string | null;
          pack_id: string | null;
          tokens_granted: number;
          amount_cents: number;
          checkout_session_id: string | null;
          processed_at: string;
        };
        Insert: {
          event_id: string;
          event_type: string;
          user_id?: string | null;
          pack_id?: string | null;
          tokens_granted?: number;
          amount_cents?: number;
          checkout_session_id?: string | null;
          processed_at?: string;
        };
        Update: {
          event_id?: string;
          event_type?: string;
          user_id?: string | null;
          pack_id?: string | null;
          tokens_granted?: number;
          amount_cents?: number;
          checkout_session_id?: string | null;
          processed_at?: string;
        };
        Relationships: [];
      };
      scheduled_runs: {
        Row: {
          id: string;
          user_id: string;
          engine_id: string;
          frequency: string;
          prompt: string;
          params: Json;
          enabled: boolean;
          last_run_at: string | null;
          last_status: string | null;
          last_error: string | null;
          next_run_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          engine_id: string;
          frequency: string;
          prompt?: string;
          params?: Json;
          enabled?: boolean;
          last_run_at?: string | null;
          last_status?: string | null;
          last_error?: string | null;
          next_run_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          engine_id?: string;
          frequency?: string;
          prompt?: string;
          params?: Json;
          enabled?: boolean;
          last_run_at?: string | null;
          last_status?: string | null;
          last_error?: string | null;
          next_run_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      token_balances: {
        Row: {
          balance: number;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          balance?: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          balance?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      token_ledger: {
        Row: {
          amount: number;
          created_at: string;
          engine_id: string | null;
          id: string;
          kind: string;
          note: string | null;
          user_id: string;
        };
        Insert: {
          amount: number;
          created_at?: string;
          engine_id?: string | null;
          id?: string;
          kind: string;
          note?: string | null;
          user_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          engine_id?: string | null;
          id?: string;
          kind?: string;
          note?: string | null;
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      claim_starter_grant: {
        Args: { _email?: string };
        Returns: Json;
      };
      fulfill_stripe_checkout: {
        Args: {
          _event_id: string;
          _event_type: string;
          _user_id: string;
          _pack_id: string;
          _tokens: number;
          _amount_cents: number;
          _order_id: string | null;
          _session_id: string;
        };
        Returns: Json;
      };
      get_user_savings_summary: {
        Args: Record<string, never>;
        Returns: Json;
      };
      grant_tokens: {
        Args: {
          _amount: number;
          _kind: string;
          _note?: string;
          _user_id: string;
        };
        Returns: number;
      };
      spend_tokens: {
        Args: { _amount: number; _engine_id: string; _user_id: string };
        Returns: number;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
