export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      assistant_quota_reservations: {
        Row: {
          actor_id: string;
          audit_id: string | null;
          id: string;
          kind: string;
          model: string;
          property_id: string;
          provider: string;
          reserved_at: string;
          subject_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          audit_id?: string | null;
          id?: string;
          kind: string;
          model: string;
          property_id: string;
          provider: string;
          reserved_at?: string;
          subject_id?: string | null;
        };
        Update: {
          actor_id?: string;
          audit_id?: string | null;
          id?: string;
          kind?: string;
          model?: string;
          property_id?: string;
          provider?: string;
          reserved_at?: string;
          subject_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_quota_reservations_audit_id_fkey";
            columns: ["audit_id"];
            isOneToOne: true;
            referencedRelation: "assistant_suggestions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "assistant_quota_reservations_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_settings: {
        Row: {
          daily_request_limit: number;
          fixture_provider: boolean;
          hotel_facts: NonNullable<Json>;
          property_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          daily_request_limit?: number;
          fixture_provider?: boolean;
          hotel_facts?: NonNullable<Json>;
          property_id: string;
          updated_at?: string;
        };
        Update: {
          daily_request_limit?: number;
          fixture_provider?: boolean;
          hotel_facts?: NonNullable<Json>;
          property_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_settings_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: true;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_suggestions: {
        Row: {
          actor_id: string;
          cost_micro_usd: number;
          created_at: string;
          flags: NonNullable<Json>;
          id: string;
          input_tokens: number;
          kind: string;
          latency_ms: number;
          model: string;
          outcome: string;
          output_tokens: number;
          property_id: string;
          provider: string;
          reference_ids: NonNullable<Json>;
          subject_id: string | null;
          suggestion_length: number | null;
          suggestion_sha256: string | null;
          tool_calls: number;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          cost_micro_usd?: number;
          created_at?: string;
          flags?: NonNullable<Json>;
          id?: string;
          input_tokens?: number;
          kind: string;
          latency_ms?: number;
          model: string;
          outcome: string;
          output_tokens?: number;
          property_id: string;
          provider: string;
          reference_ids?: NonNullable<Json>;
          subject_id?: string | null;
          suggestion_length?: number | null;
          suggestion_sha256?: string | null;
          tool_calls?: number;
        };
        Update: {
          actor_id?: string;
          cost_micro_usd?: number;
          created_at?: string;
          flags?: NonNullable<Json>;
          id?: string;
          input_tokens?: number;
          kind?: string;
          latency_ms?: number;
          model?: string;
          outcome?: string;
          output_tokens?: number;
          property_id?: string;
          provider?: string;
          reference_ids?: NonNullable<Json>;
          subject_id?: string | null;
          suggestion_length?: number | null;
          suggestion_sha256?: string | null;
          tool_calls?: number;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_suggestions_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_events: {
        Row: {
          action: string;
          actor_id: string | null;
          details: NonNullable<Json>;
          id: number;
          occurred_at: string;
          property_id: string;
          record_id: string | null;
          record_type: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id?: string | null;
          details?: NonNullable<Json>;
          id?: never;
          occurred_at?: string;
          property_id: string;
          record_id?: string | null;
          record_type: string;
        };
        Update: {
          action?: string;
          actor_id?: string | null;
          details?: NonNullable<Json>;
          id?: never;
          occurred_at?: string;
          property_id?: string;
          record_id?: string | null;
          record_type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "audit_events_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      channel_accounts: {
        Row: {
          account_ref: string;
          address: string | null;
          channel: string;
          created_at: string;
          enabled: boolean;
          id: string;
          property_id: string;
          provider: string;
          sender_name: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_ref: string;
          address?: string | null;
          channel: string;
          created_at?: string;
          enabled?: boolean;
          id?: string;
          property_id: string;
          provider: string;
          sender_name?: string | null;
          updated_at?: string;
        };
        Update: {
          account_ref?: string;
          address?: string | null;
          channel?: string;
          created_at?: string;
          enabled?: boolean;
          id?: string;
          property_id?: string;
          provider?: string;
          sender_name?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "channel_accounts_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      channel_job_events: {
        Row: {
          actor_id: string | null;
          code: string | null;
          correlation_id: string;
          id: number;
          job_id: string;
          occurred_at: string;
          property_id: string;
          reason: string | null;
          type: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          code?: string | null;
          correlation_id: string;
          id?: never;
          job_id: string;
          occurred_at?: string;
          property_id: string;
          reason?: string | null;
          type: string;
        };
        Update: {
          actor_id?: string | null;
          code?: string | null;
          correlation_id?: string;
          id?: never;
          job_id?: string;
          occurred_at?: string;
          property_id?: string;
          reason?: string | null;
          type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "channel_job_events_job_id_property_id_fkey";
            columns: ["job_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "channel_jobs";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      channel_jobs: {
        Row: {
          account_ref: string;
          attempts: number;
          available_at: string;
          causation_id: string | null;
          claims: number;
          completed_at: string | null;
          correlation_id: string;
          created_at: string;
          dedupe_key: string;
          direction: string;
          dispatch_started_at: string | null;
          external_ref: string | null;
          id: string;
          kind: string;
          last_error_code: string | null;
          last_error_message: string | null;
          lease_expires_at: string | null;
          lease_owner: string | null;
          lease_token: string | null;
          max_attempts: number;
          normalized: NonNullable<Json>;
          park_reason: string | null;
          payload_hash: string;
          payload_ref: string | null;
          payload_version: number;
          prior_outcome_unknown: boolean;
          property_id: string;
          provider: string;
          retry_safety: string;
          scope_key: string | null;
          source_revision: number | null;
          state: string;
          superseded_by: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_ref: string;
          attempts?: number;
          available_at?: string;
          causation_id?: string | null;
          claims?: number;
          completed_at?: string | null;
          correlation_id: string;
          created_at?: string;
          dedupe_key: string;
          direction: string;
          dispatch_started_at?: string | null;
          external_ref?: string | null;
          id?: string;
          kind: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          lease_owner?: string | null;
          lease_token?: string | null;
          max_attempts: number;
          normalized?: NonNullable<Json>;
          park_reason?: string | null;
          payload_hash: string;
          payload_ref?: string | null;
          payload_version: number;
          prior_outcome_unknown?: boolean;
          property_id: string;
          provider: string;
          retry_safety: string;
          scope_key?: string | null;
          source_revision?: number | null;
          state?: string;
          superseded_by?: string | null;
          updated_at?: string;
        };
        Update: {
          account_ref?: string;
          attempts?: number;
          available_at?: string;
          causation_id?: string | null;
          claims?: number;
          completed_at?: string | null;
          correlation_id?: string;
          created_at?: string;
          dedupe_key?: string;
          direction?: string;
          dispatch_started_at?: string | null;
          external_ref?: string | null;
          id?: string;
          kind?: string;
          last_error_code?: string | null;
          last_error_message?: string | null;
          lease_expires_at?: string | null;
          lease_owner?: string | null;
          lease_token?: string | null;
          max_attempts?: number;
          normalized?: NonNullable<Json>;
          park_reason?: string | null;
          payload_hash?: string;
          payload_ref?: string | null;
          payload_version?: number;
          prior_outcome_unknown?: boolean;
          property_id?: string;
          provider?: string;
          retry_safety?: string;
          scope_key?: string | null;
          source_revision?: number | null;
          state?: string;
          superseded_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "channel_jobs_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      channel_revision_watermarks: {
        Row: {
          job_id: string;
          property_id: string;
          published_revision: number;
          scope_key: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          job_id: string;
          property_id: string;
          published_revision: number;
          scope_key: string;
          updated_at?: string;
        };
        Update: {
          job_id?: string;
          property_id?: string;
          published_revision?: number;
          scope_key?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "channel_revision_watermarks_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      cloudbeds_reservations: {
        Row: {
          adults: number;
          arrival: string;
          balance_currency: string | null;
          balance_minor: number | null;
          balance_source: string | null;
          children: number;
          cloudbeds_id: string;
          date_modified: string;
          departure: string;
          guest_name: string;
          property_id: string;
          room_canceled: boolean;
          room_name: string | null;
          room_type_name: string | null;
          source_currency: string | null;
          source_name: string | null;
          status: string;
          sub_reservation_id: string;
          synced_at: string;
        };
        ComputedFields: never;
        Insert: {
          adults?: number;
          arrival: string;
          balance_currency?: string | null;
          balance_minor?: number | null;
          balance_source?: string | null;
          children?: number;
          cloudbeds_id: string;
          date_modified: string;
          departure: string;
          guest_name: string;
          property_id: string;
          room_canceled?: boolean;
          room_name?: string | null;
          room_type_name?: string | null;
          source_currency?: string | null;
          source_name?: string | null;
          status: string;
          sub_reservation_id?: string;
          synced_at?: string;
        };
        Update: {
          adults?: number;
          arrival?: string;
          balance_currency?: string | null;
          balance_minor?: number | null;
          balance_source?: string | null;
          children?: number;
          cloudbeds_id?: string;
          date_modified?: string;
          departure?: string;
          guest_name?: string;
          property_id?: string;
          room_canceled?: boolean;
          room_name?: string | null;
          room_type_name?: string | null;
          source_currency?: string | null;
          source_name?: string | null;
          status?: string;
          sub_reservation_id?: string;
          synced_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "cloudbeds_reservations_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      cloudbeds_sync_leases: {
        Row: {
          expires_at: string;
          property_id: string;
          token: string;
        };
        ComputedFields: never;
        Insert: {
          expires_at: string;
          property_id: string;
          token: string;
        };
        Update: {
          expires_at?: string;
          property_id?: string;
          token?: string;
        };
        Relationships: [
          {
            foreignKeyName: "cloudbeds_sync_leases_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: true;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      cloudbeds_sync_runs: {
        Row: {
          cursor_at: string | null;
          error_code: string | null;
          finished_at: string;
          id: string;
          property_id: string;
          requests: number;
          reservations: number;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          cursor_at?: string | null;
          error_code?: string | null;
          finished_at?: string;
          id?: string;
          property_id: string;
          requests: number;
          reservations?: number;
          status: string;
        };
        Update: {
          cursor_at?: string | null;
          error_code?: string | null;
          finished_at?: string;
          id?: string;
          property_id?: string;
          requests?: number;
          reservations?: number;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "cloudbeds_sync_runs_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      experience_booking_events: {
        Row: {
          action: string;
          actor_id: string;
          booking_id: string;
          details: NonNullable<Json>;
          from_status: string | null;
          id: number;
          occurred_at: string;
          property_id: string;
          reason: string | null;
          supplier_reference: string | null;
          to_status: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id: string;
          booking_id: string;
          details?: NonNullable<Json>;
          from_status?: string | null;
          id?: never;
          occurred_at?: string;
          property_id: string;
          reason?: string | null;
          supplier_reference?: string | null;
          to_status: string;
        };
        Update: {
          action?: string;
          actor_id?: string;
          booking_id?: string;
          details?: NonNullable<Json>;
          from_status?: string | null;
          id?: never;
          occurred_at?: string;
          property_id?: string;
          reason?: string | null;
          supplier_reference?: string | null;
          to_status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "experience_booking_events_booking_id_property_id_fkey";
            columns: ["booking_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "experience_bookings";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      experience_bookings: {
        Row: {
          charge_entry_id: string | null;
          charge_folio_id: string | null;
          charge_policy: string;
          created_at: string;
          created_by: string;
          currency: string;
          flight_number: string | null;
          guest_id: string | null;
          id: string;
          item_id: string;
          item_name: string;
          kind: string;
          notes: string | null;
          pax: number;
          pickup_location: string | null;
          pickup_time: string | null;
          pricing_unit: string;
          property_id: string;
          reservation_id: string;
          reversal_entry_id: string | null;
          revision: number;
          service_date: string;
          start_time: string;
          status: string;
          supplier_cost_total_minor: number | null;
          supplier_id: string;
          supplier_name: string;
          supplier_reference: string | null;
          total_minor: number;
          unit_price_minor: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          charge_entry_id?: string | null;
          charge_folio_id?: string | null;
          charge_policy: string;
          created_at?: string;
          created_by: string;
          currency: string;
          flight_number?: string | null;
          guest_id?: string | null;
          id?: string;
          item_id: string;
          item_name: string;
          kind: string;
          notes?: string | null;
          pax: number;
          pickup_location?: string | null;
          pickup_time?: string | null;
          pricing_unit: string;
          property_id: string;
          reservation_id: string;
          reversal_entry_id?: string | null;
          revision?: number;
          service_date: string;
          start_time: string;
          status?: string;
          supplier_cost_total_minor?: number | null;
          supplier_id: string;
          supplier_name: string;
          supplier_reference?: string | null;
          total_minor: number;
          unit_price_minor: number;
          updated_at?: string;
        };
        Update: {
          charge_entry_id?: string | null;
          charge_folio_id?: string | null;
          charge_policy?: string;
          created_at?: string;
          created_by?: string;
          currency?: string;
          flight_number?: string | null;
          guest_id?: string | null;
          id?: string;
          item_id?: string;
          item_name?: string;
          kind?: string;
          notes?: string | null;
          pax?: number;
          pickup_location?: string | null;
          pickup_time?: string | null;
          pricing_unit?: string;
          property_id?: string;
          reservation_id?: string;
          reversal_entry_id?: string | null;
          revision?: number;
          service_date?: string;
          start_time?: string;
          status?: string;
          supplier_cost_total_minor?: number | null;
          supplier_id?: string;
          supplier_name?: string;
          supplier_reference?: string | null;
          total_minor?: number;
          unit_price_minor?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "experience_bookings_charge_entry_id_fkey";
            columns: ["charge_entry_id"];
            isOneToOne: true;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "experience_bookings_charge_folio_id_property_id_fkey";
            columns: ["charge_folio_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "folios";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "experience_bookings_guest_id_property_id_fkey";
            columns: ["guest_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "guests";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "experience_bookings_item_id_property_id_fkey";
            columns: ["item_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "experience_items";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "experience_bookings_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "experience_bookings_reversal_entry_id_fkey";
            columns: ["reversal_entry_id"];
            isOneToOne: true;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "experience_bookings_supplier_id_property_id_fkey";
            columns: ["supplier_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "experience_suppliers";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      experience_items: {
        Row: {
          active: boolean;
          capacity: number;
          charge_policy: string;
          created_at: string;
          created_by: string | null;
          currency: string;
          default_pickup: string | null;
          description: string | null;
          duration_minutes: number | null;
          id: string;
          kind: string;
          name: string;
          pickup_notes: string | null;
          price_minor: number;
          pricing_unit: string;
          property_id: string;
          revision: number;
          supplier_cost_minor: number | null;
          supplier_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          capacity: number;
          charge_policy?: string;
          created_at?: string;
          created_by?: string | null;
          currency: string;
          default_pickup?: string | null;
          description?: string | null;
          duration_minutes?: number | null;
          id?: string;
          kind: string;
          name: string;
          pickup_notes?: string | null;
          price_minor: number;
          pricing_unit: string;
          property_id: string;
          revision?: number;
          supplier_cost_minor?: number | null;
          supplier_id: string;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          capacity?: number;
          charge_policy?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          default_pickup?: string | null;
          description?: string | null;
          duration_minutes?: number | null;
          id?: string;
          kind?: string;
          name?: string;
          pickup_notes?: string | null;
          price_minor?: number;
          pricing_unit?: string;
          property_id?: string;
          revision?: number;
          supplier_cost_minor?: number | null;
          supplier_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "experience_items_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "experience_items_supplier_id_property_id_fkey";
            columns: ["supplier_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "experience_suppliers";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      experience_requests: {
        Row: {
          actor_id: string;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "experience_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      experience_suppliers: {
        Row: {
          active: boolean;
          created_at: string;
          created_by: string | null;
          email: string | null;
          id: string;
          name: string;
          notes: string | null;
          phone: string | null;
          property_id: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          created_by?: string | null;
          email?: string | null;
          id?: string;
          name: string;
          notes?: string | null;
          phone?: string | null;
          property_id: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          created_by?: string | null;
          email?: string | null;
          id?: string;
          name?: string;
          notes?: string | null;
          phone?: string | null;
          property_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "experience_suppliers_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      finance_currencies: {
        Row: {
          currency: string;
          minor_unit_scale: number;
          property_id: string;
        };
        ComputedFields: never;
        Insert: {
          currency: string;
          minor_unit_scale: number;
          property_id: string;
        };
        Update: {
          currency?: string;
          minor_unit_scale?: number;
          property_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "finance_currencies_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      finance_import_reconciliations: {
        Row: {
          confirmed_at: string;
          confirmed_by: string;
          confirmed_currency: string;
          financial_entry_id: string | null;
          folio_id: string;
          id: string;
          opening_amount_minor: number;
          property_id: string;
          reason: string;
          reservation_id: string;
          summary_id: string;
        };
        ComputedFields: never;
        Insert: {
          confirmed_at?: string;
          confirmed_by: string;
          confirmed_currency: string;
          financial_entry_id?: string | null;
          folio_id: string;
          id?: string;
          opening_amount_minor: number;
          property_id: string;
          reason: string;
          reservation_id: string;
          summary_id: string;
        };
        Update: {
          confirmed_at?: string;
          confirmed_by?: string;
          confirmed_currency?: string;
          financial_entry_id?: string | null;
          folio_id?: string;
          id?: string;
          opening_amount_minor?: number;
          property_id?: string;
          reason?: string;
          reservation_id?: string;
          summary_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "finance_import_reconciliation_summary_id_property_id_reser_fkey";
            columns: ["summary_id", "property_id", "reservation_id"];
            isOneToOne: false;
            referencedRelation: "finance_import_summaries";
            referencedColumns: ["id", "property_id", "reservation_id"];
          },
          {
            foreignKeyName: "finance_import_reconciliations_financial_entry_id_fkey";
            columns: ["financial_entry_id"];
            isOneToOne: true;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "finance_import_reconciliations_folio_id_property_id_fkey";
            columns: ["folio_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "folios";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      finance_import_summaries: {
        Row: {
          created_at: string;
          created_by: string;
          currency: string | null;
          id: string;
          paid_minor: string | null;
          property_id: string;
          reported_balance_minor: string | null;
          reservation_id: string;
          source: string;
          source_reference: string;
          source_status: string;
          superseded_at: string | null;
          superseded_by: string | null;
          total_minor: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by: string;
          currency?: string | null;
          id?: string;
          paid_minor?: string | null;
          property_id: string;
          reported_balance_minor?: string | null;
          reservation_id: string;
          source: string;
          source_reference: string;
          source_status: string;
          superseded_at?: string | null;
          superseded_by?: string | null;
          total_minor?: string | null;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          currency?: string | null;
          id?: string;
          paid_minor?: string | null;
          property_id?: string;
          reported_balance_minor?: string | null;
          reservation_id?: string;
          source?: string;
          source_reference?: string;
          source_status?: string;
          superseded_at?: string | null;
          superseded_by?: string | null;
          total_minor?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "finance_import_summaries_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "finance_import_summaries_superseded_by_fkey";
            columns: ["superseded_by"];
            isOneToOne: false;
            referencedRelation: "finance_import_summaries";
            referencedColumns: ["id"];
          },
        ];
      };
      finance_requests: {
        Row: {
          actor_id: string;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "finance_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      financial_entries: {
        Row: {
          amount_minor: number;
          created_by: string | null;
          currency: string;
          description: string;
          folio_id: string;
          id: string;
          is_deposit: boolean;
          kind: Database["public"]["Enums"]["financial_entry_kind"];
          occurred_at: string;
          payment_method: string | null;
          property_id: string;
          reason: string | null;
          reverses_entry_id: string | null;
          source: string;
          source_reference: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          created_by?: string | null;
          currency: string;
          description: string;
          folio_id: string;
          id?: string;
          is_deposit?: boolean;
          kind: Database["public"]["Enums"]["financial_entry_kind"];
          occurred_at?: string;
          payment_method?: string | null;
          property_id: string;
          reason?: string | null;
          reverses_entry_id?: string | null;
          source?: string;
          source_reference?: string | null;
        };
        Update: {
          amount_minor?: number;
          created_by?: string | null;
          currency?: string;
          description?: string;
          folio_id?: string;
          id?: string;
          is_deposit?: boolean;
          kind?: Database["public"]["Enums"]["financial_entry_kind"];
          occurred_at?: string;
          payment_method?: string | null;
          property_id?: string;
          reason?: string | null;
          reverses_entry_id?: string | null;
          source?: string;
          source_reference?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "financial_entries_folio_id_property_id_fkey";
            columns: ["folio_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "folios";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "financial_entries_reverses_entry_id_fkey";
            columns: ["reverses_entry_id"];
            isOneToOne: false;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
        ];
      };
      folios: {
        Row: {
          created_at: string;
          currency: string;
          id: string;
          property_id: string;
          reservation_id: string;
          revision: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency: string;
          id?: string;
          property_id: string;
          reservation_id: string;
          revision?: number;
        };
        Update: {
          created_at?: string;
          currency?: string;
          id?: string;
          property_id?: string;
          reservation_id?: string;
          revision?: number;
        };
        Relationships: [
          {
            foreignKeyName: "folios_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      guests: {
        Row: {
          created_at: string;
          email: string | null;
          full_name: string;
          id: string;
          notes: string | null;
          phone: string | null;
          property_id: string;
          revision: number;
          source: Database["public"]["Enums"]["reservation_source"] | null;
          source_reference: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email?: string | null;
          full_name: string;
          id?: string;
          notes?: string | null;
          phone?: string | null;
          property_id: string;
          revision?: number;
          source?: Database["public"]["Enums"]["reservation_source"] | null;
          source_reference?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          email?: string | null;
          full_name?: string;
          id?: string;
          notes?: string | null;
          phone?: string | null;
          property_id?: string;
          revision?: number;
          source?: Database["public"]["Enums"]["reservation_source"] | null;
          source_reference?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "guests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      import_batches: {
        Row: {
          changed_count: number;
          confirmed_currency: string | null;
          created_at: string;
          created_by: string;
          created_count: number;
          duplicate_count: number;
          existing_count: number;
          export_date: string | null;
          file_name: string;
          file_sha256: string;
          id: string;
          idempotency_key: string;
          latest_booked_on: string | null;
          property_id: string;
          quarantined_count: number;
          request_hash: string;
          result: Json | null;
          row_count: number;
          source_system: string;
          summary_pending_currency_count: number;
          summary_recorded_count: number;
          updated_count: number;
        };
        ComputedFields: never;
        Insert: {
          changed_count?: number;
          confirmed_currency?: string | null;
          created_at?: string;
          created_by: string;
          created_count?: number;
          duplicate_count?: number;
          existing_count?: number;
          export_date?: string | null;
          file_name: string;
          file_sha256: string;
          id?: string;
          idempotency_key: string;
          latest_booked_on?: string | null;
          property_id: string;
          quarantined_count?: number;
          request_hash: string;
          result?: Json | null;
          row_count: number;
          source_system: string;
          summary_pending_currency_count?: number;
          summary_recorded_count?: number;
          updated_count?: number;
        };
        Update: {
          changed_count?: number;
          confirmed_currency?: string | null;
          created_at?: string;
          created_by?: string;
          created_count?: number;
          duplicate_count?: number;
          existing_count?: number;
          export_date?: string | null;
          file_name?: string;
          file_sha256?: string;
          id?: string;
          idempotency_key?: string;
          latest_booked_on?: string | null;
          property_id?: string;
          quarantined_count?: number;
          request_hash?: string;
          result?: Json | null;
          row_count?: number;
          source_system?: string;
          summary_pending_currency_count?: number;
          summary_recorded_count?: number;
          updated_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: "import_batches_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      import_reservation_links: {
        Row: {
          batch_id: string;
          created_at: string;
          imported_notes: string | null;
          property_id: string;
          reservation_id: string;
          reservation_revision: number | null;
          row_hash: string;
          source_id: string;
          source_system: string;
          updated_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          batch_id: string;
          created_at?: string;
          imported_notes?: string | null;
          property_id: string;
          reservation_id: string;
          reservation_revision?: number | null;
          row_hash: string;
          source_id: string;
          source_system: string;
          updated_at?: string | null;
        };
        Update: {
          batch_id?: string;
          created_at?: string;
          imported_notes?: string | null;
          property_id?: string;
          reservation_id?: string;
          reservation_revision?: number | null;
          row_hash?: string;
          source_id?: string;
          source_system?: string;
          updated_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "import_reservation_links_batch_id_property_id_fkey";
            columns: ["batch_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "import_batches";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "import_reservation_links_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      import_rows: {
        Row: {
          batch_id: string;
          changes: NonNullable<Json>;
          created_at: string;
          financial_outcome: string;
          id: string;
          outcome: string;
          property_id: string;
          reasons: NonNullable<Json>;
          reservation_code: string | null;
          reservation_id: string | null;
          row_hash: string;
          row_number: number;
          source_data: NonNullable<Json>;
          source_id: string | null;
          summary_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          batch_id: string;
          changes?: NonNullable<Json>;
          created_at?: string;
          financial_outcome: string;
          id?: string;
          outcome: string;
          property_id: string;
          reasons?: NonNullable<Json>;
          reservation_code?: string | null;
          reservation_id?: string | null;
          row_hash: string;
          row_number: number;
          source_data: NonNullable<Json>;
          source_id?: string | null;
          summary_id?: string | null;
        };
        Update: {
          batch_id?: string;
          changes?: NonNullable<Json>;
          created_at?: string;
          financial_outcome?: string;
          id?: string;
          outcome?: string;
          property_id?: string;
          reasons?: NonNullable<Json>;
          reservation_code?: string | null;
          reservation_id?: string | null;
          row_hash?: string;
          row_number?: number;
          source_data?: NonNullable<Json>;
          source_id?: string | null;
          summary_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "import_rows_batch_id_property_id_fkey";
            columns: ["batch_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "import_batches";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "import_rows_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      inventory_blocks: {
        Row: {
          arrival: string;
          created_at: string;
          created_by: string;
          departure: string;
          id: string;
          nights: unknown;
          property_id: string;
          reason: string;
          released_at: string | null;
          room_id: string;
        };
        ComputedFields: never;
        Insert: {
          arrival: string;
          created_at?: string;
          created_by: string;
          departure: string;
          id?: string;
          nights?: never;
          property_id: string;
          reason: string;
          released_at?: string | null;
          room_id: string;
        };
        Update: {
          arrival?: string;
          created_at?: string;
          created_by?: string;
          departure?: string;
          id?: string;
          nights?: never;
          property_id?: string;
          reason?: string;
          released_at?: string | null;
          room_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "inventory_blocks_room_id_property_id_fkey";
            columns: ["room_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      inventory_nights: {
        Row: {
          blocked: number;
          capacity: number;
          committed: number;
          night: string;
          property_id: string;
          room_type_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          blocked?: number;
          capacity: number;
          committed?: number;
          night: string;
          property_id: string;
          room_type_id: string;
          updated_at?: string;
        };
        Update: {
          blocked?: number;
          capacity?: number;
          committed?: number;
          night?: string;
          property_id?: string;
          room_type_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "inventory_nights_room_type_id_property_id_fkey";
            columns: ["room_type_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "room_types";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      inventory_sources: {
        Row: {
          mode: string;
          property_id: string;
          revision: number;
        };
        ComputedFields: never;
        Insert: {
          mode: string;
          property_id: string;
          revision?: number;
        };
        Update: {
          mode?: string;
          property_id?: string;
          revision?: number;
        };
        Relationships: [
          {
            foreignKeyName: "inventory_sources_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: true;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      membership_grants: {
        Row: {
          granted_at: string;
          granted_by: string | null;
          membership_id: string;
          permission: string;
        };
        ComputedFields: never;
        Insert: {
          granted_at?: string;
          granted_by?: string | null;
          membership_id: string;
          permission: string;
        };
        Update: {
          granted_at?: string;
          granted_by?: string | null;
          membership_id?: string;
          permission?: string;
        };
        Relationships: [
          {
            foreignKeyName: "membership_grants_membership_id_fkey";
            columns: ["membership_id"];
            isOneToOne: false;
            referencedRelation: "memberships";
            referencedColumns: ["id"];
          },
        ];
      };
      memberships: {
        Row: {
          active: boolean;
          created_at: string;
          display_name: string;
          id: string;
          property_id: string;
          role: Database["public"]["Enums"]["staff_role"];
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          display_name: string;
          id?: string;
          property_id: string;
          role: Database["public"]["Enums"]["staff_role"];
          user_id: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          display_name?: string;
          id?: string;
          property_id?: string;
          role?: Database["public"]["Enums"]["staff_role"];
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "memberships_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      message_drafts: {
        Row: {
          body: string;
          created_at: string;
          created_by: string;
          id: string;
          property_id: string;
          revision: number;
          status: string;
          thread_id: string;
          updated_at: string;
          updated_by: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          created_at?: string;
          created_by: string;
          id?: string;
          property_id: string;
          revision?: number;
          status?: string;
          thread_id: string;
          updated_at?: string;
          updated_by: string;
        };
        Update: {
          body?: string;
          created_at?: string;
          created_by?: string;
          id?: string;
          property_id?: string;
          revision?: number;
          status?: string;
          thread_id?: string;
          updated_at?: string;
          updated_by?: string;
        };
        Relationships: [
          {
            foreignKeyName: "message_drafts_thread_id_property_id_fkey";
            columns: ["thread_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "message_threads";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      message_send_attempts: {
        Row: {
          actor_id: string;
          attempted_at: string;
          channel: string;
          draft_id: string;
          draft_revision: number;
          id: number;
          message_id: string | null;
          outcome: string;
          property_id: string;
          template_name: string | null;
          thread_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          attempted_at?: string;
          channel: string;
          draft_id: string;
          draft_revision: number;
          id?: never;
          message_id?: string | null;
          outcome: string;
          property_id: string;
          template_name?: string | null;
          thread_id: string;
        };
        Update: {
          actor_id?: string;
          attempted_at?: string;
          channel?: string;
          draft_id?: string;
          draft_revision?: number;
          id?: never;
          message_id?: string | null;
          outcome?: string;
          property_id?: string;
          template_name?: string | null;
          thread_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "message_send_attempts_draft_id_property_id_fkey";
            columns: ["draft_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "message_drafts";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "message_send_attempts_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: false;
            referencedRelation: "messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "message_send_attempts_thread_id_property_id_fkey";
            columns: ["thread_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "message_threads";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      message_threads: {
        Row: {
          channel: string;
          created_at: string;
          created_by: string | null;
          external_conversation_id: string | null;
          guest_id: string | null;
          id: string;
          last_message_at: string | null;
          property_id: string;
          reservation_id: string | null;
          revision: number;
          subject: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          created_at?: string;
          created_by?: string | null;
          external_conversation_id?: string | null;
          guest_id?: string | null;
          id?: string;
          last_message_at?: string | null;
          property_id: string;
          reservation_id?: string | null;
          revision?: number;
          subject?: string | null;
          updated_at?: string;
        };
        Update: {
          channel?: string;
          created_at?: string;
          created_by?: string | null;
          external_conversation_id?: string | null;
          guest_id?: string | null;
          id?: string;
          last_message_at?: string | null;
          property_id?: string;
          reservation_id?: string | null;
          revision?: number;
          subject?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "message_threads_guest_id_property_id_fkey";
            columns: ["guest_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "guests";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "message_threads_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "message_threads_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      messages: {
        Row: {
          attachments: NonNullable<Json>;
          automated_kind: string | null;
          body: string;
          channel: string;
          channel_job_id: string | null;
          delivery_state: string;
          direction: string;
          error_code: string | null;
          error_detail: string | null;
          external_message_id: string | null;
          id: string;
          property_id: string;
          provider_occurred_at: string | null;
          recorded_at: string;
          sender_address: string | null;
          sender_display: string | null;
          sent_by: string | null;
          source_event_hash: string;
          source_event_key: string;
          thread_id: string;
        };
        ComputedFields: never;
        Insert: {
          attachments?: NonNullable<Json>;
          automated_kind?: string | null;
          body: string;
          channel: string;
          channel_job_id?: string | null;
          delivery_state: string;
          direction: string;
          error_code?: string | null;
          error_detail?: string | null;
          external_message_id?: string | null;
          id?: string;
          property_id: string;
          provider_occurred_at?: string | null;
          recorded_at?: string;
          sender_address?: string | null;
          sender_display?: string | null;
          sent_by?: string | null;
          source_event_hash: string;
          source_event_key: string;
          thread_id: string;
        };
        Update: {
          attachments?: NonNullable<Json>;
          automated_kind?: string | null;
          body?: string;
          channel?: string;
          channel_job_id?: string | null;
          delivery_state?: string;
          direction?: string;
          error_code?: string | null;
          error_detail?: string | null;
          external_message_id?: string | null;
          id?: string;
          property_id?: string;
          provider_occurred_at?: string | null;
          recorded_at?: string;
          sender_address?: string | null;
          sender_display?: string | null;
          sent_by?: string | null;
          source_event_hash?: string;
          source_event_key?: string;
          thread_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "messages_channel_job_id_fkey";
            columns: ["channel_job_id"];
            isOneToOne: false;
            referencedRelation: "channel_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "messages_thread_id_property_id_channel_fkey";
            columns: ["thread_id", "property_id", "channel"];
            isOneToOne: false;
            referencedRelation: "message_threads";
            referencedColumns: ["id", "property_id", "channel"];
          },
        ];
      };
      messaging_requests: {
        Row: {
          actor_id: string;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "messaging_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      nestiz_calendar_state: {
        Row: {
          external_room_id: string;
          fields: NonNullable<Json>;
          night: string;
          property_id: string;
          pushed_at: string;
        };
        ComputedFields: never;
        Insert: {
          external_room_id: string;
          fields?: NonNullable<Json>;
          night: string;
          property_id: string;
          pushed_at?: string;
        };
        Update: {
          external_room_id?: string;
          fields?: NonNullable<Json>;
          night?: string;
          property_id?: string;
          pushed_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "nestiz_calendar_state_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      nestiz_direct_mirrors: {
        Row: {
          active: boolean;
          created_at: string;
          desired: NonNullable<Json>;
          desired_hash: string;
          external_room_id: string;
          last_result: string | null;
          last_result_at: string | null;
          last_revision: number;
          nestiz_booking_id: string | null;
          property_id: string;
          source_id: string;
          source_kind: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active: boolean;
          created_at?: string;
          desired: NonNullable<Json>;
          desired_hash: string;
          external_room_id: string;
          last_result?: string | null;
          last_result_at?: string | null;
          last_revision: number;
          nestiz_booking_id?: string | null;
          property_id: string;
          source_id: string;
          source_kind: string;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          desired?: NonNullable<Json>;
          desired_hash?: string;
          external_room_id?: string;
          last_result?: string | null;
          last_result_at?: string | null;
          last_revision?: number;
          nestiz_booking_id?: string | null;
          property_id?: string;
          source_id?: string;
          source_kind?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "nestiz_direct_mirrors_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      nestiz_sync_state: {
        Row: {
          account_ref: string;
          booking_cursor: string | null;
          bookings_received: number;
          last_error_code: string | null;
          last_full_sync_at: string | null;
          last_pull_at: string | null;
          last_pull_ok_at: string | null;
          last_reconcile_at: string | null;
          property_id: string;
          reconcile_mismatches: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_ref: string;
          booking_cursor?: string | null;
          bookings_received?: number;
          last_error_code?: string | null;
          last_full_sync_at?: string | null;
          last_pull_at?: string | null;
          last_pull_ok_at?: string | null;
          last_reconcile_at?: string | null;
          property_id: string;
          reconcile_mismatches?: number;
          updated_at?: string;
        };
        Update: {
          account_ref?: string;
          booking_cursor?: string | null;
          bookings_received?: number;
          last_error_code?: string | null;
          last_full_sync_at?: string | null;
          last_pull_at?: string | null;
          last_pull_ok_at?: string | null;
          last_reconcile_at?: string | null;
          property_id?: string;
          reconcile_mismatches?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "nestiz_sync_state_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      operations_requests: {
        Row: {
          actor_id: string;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "operations_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      operations_task_events: {
        Row: {
          action: string;
          actor_id: string;
          assignee_membership_id: string | null;
          from_status: string | null;
          id: number;
          occurred_at: string;
          property_id: string;
          reason: string | null;
          task_id: string;
          to_status: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id: string;
          assignee_membership_id?: string | null;
          from_status?: string | null;
          id?: never;
          occurred_at?: string;
          property_id: string;
          reason?: string | null;
          task_id: string;
          to_status: string;
        };
        Update: {
          action?: string;
          actor_id?: string;
          assignee_membership_id?: string | null;
          from_status?: string | null;
          id?: never;
          occurred_at?: string;
          property_id?: string;
          reason?: string | null;
          task_id?: string;
          to_status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "operations_task_events_task_id_property_id_fkey";
            columns: ["task_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "operations_tasks";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      operations_tasks: {
        Row: {
          assignee_membership_id: string | null;
          created_at: string;
          created_by: string;
          details: string | null;
          due_date: string | null;
          id: string;
          kind: string;
          property_id: string;
          revision: number;
          room_id: string | null;
          status: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          assignee_membership_id?: string | null;
          created_at?: string;
          created_by: string;
          details?: string | null;
          due_date?: string | null;
          id?: string;
          kind: string;
          property_id: string;
          revision?: number;
          room_id?: string | null;
          status?: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          assignee_membership_id?: string | null;
          created_at?: string;
          created_by?: string;
          details?: string | null;
          due_date?: string | null;
          id?: string;
          kind?: string;
          property_id?: string;
          revision?: number;
          room_id?: string | null;
          status?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "operations_tasks_assignee_membership_id_fkey";
            columns: ["assignee_membership_id"];
            isOneToOne: false;
            referencedRelation: "memberships";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "operations_tasks_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "operations_tasks_room_id_property_id_fkey";
            columns: ["room_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      ota_ari_state: {
        Row: {
          kind: string;
          last_hash: string;
          last_revision: number;
          property_id: string;
          provider: string;
          scope_key: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          kind: string;
          last_hash: string;
          last_revision: number;
          property_id: string;
          provider: string;
          scope_key: string;
          updated_at?: string;
        };
        Update: {
          kind?: string;
          last_hash?: string;
          last_revision?: number;
          property_id?: string;
          provider?: string;
          scope_key?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ota_ari_state_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      ota_channel_settings: {
        Row: {
          access_state: string;
          ari_window_days: number;
          last_ari_plan_at: string | null;
          last_pull_at: string | null;
          last_pull_code: string | null;
          last_pull_ok_at: string | null;
          property_id: string;
          provider: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          access_state?: string;
          ari_window_days?: number;
          last_ari_plan_at?: string | null;
          last_pull_at?: string | null;
          last_pull_code?: string | null;
          last_pull_ok_at?: string | null;
          property_id: string;
          provider: string;
          updated_at?: string;
        };
        Update: {
          access_state?: string;
          ari_window_days?: number;
          last_ari_plan_at?: string | null;
          last_pull_at?: string | null;
          last_pull_code?: string | null;
          last_pull_ok_at?: string | null;
          property_id?: string;
          provider?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ota_channel_settings_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      ota_product_mappings: {
        Row: {
          created_at: string;
          created_by: string | null;
          external_rate_id: string;
          external_room_id: string;
          id: string;
          property_id: string;
          provider: string;
          rate_plan_id: string;
          room_type_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          external_rate_id: string;
          external_room_id: string;
          id?: string;
          property_id: string;
          provider: string;
          rate_plan_id: string;
          room_type_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          external_rate_id?: string;
          external_room_id?: string;
          id?: string;
          property_id?: string;
          provider?: string;
          rate_plan_id?: string;
          room_type_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ota_product_mappings_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ota_product_mappings_rate_plan_id_property_id_fkey";
            columns: ["rate_plan_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rate_plans";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "ota_product_mappings_room_type_id_property_id_fkey";
            columns: ["room_type_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "room_types";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      ota_reservation_conflicts: {
        Row: {
          created_at: string;
          detail: NonNullable<Json>;
          event: NonNullable<Json>;
          external_reservation_id: string;
          external_version: number;
          id: string;
          kind: string;
          occurrences: number;
          property_id: string;
          provider: string;
          reservation_id: string | null;
          resolution: string | null;
          resolution_reason: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          detail?: NonNullable<Json>;
          event: NonNullable<Json>;
          external_reservation_id: string;
          external_version: number;
          id?: string;
          kind: string;
          occurrences?: number;
          property_id: string;
          provider: string;
          reservation_id?: string | null;
          resolution?: string | null;
          resolution_reason?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          detail?: NonNullable<Json>;
          event?: NonNullable<Json>;
          external_reservation_id?: string;
          external_version?: number;
          id?: string;
          kind?: string;
          occurrences?: number;
          property_id?: string;
          provider?: string;
          reservation_id?: string | null;
          resolution?: string | null;
          resolution_reason?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ota_reservation_conflicts_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      ota_reservation_events: {
        Row: {
          actor_id: string | null;
          conflict_id: string | null;
          created_at: string;
          event_status: string;
          external_reservation_id: string;
          external_version: number;
          idempotency_key: string;
          outcome: string;
          property_id: string;
          provider: string;
          request_hash: string;
          reservation_id: string | null;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          conflict_id?: string | null;
          created_at?: string;
          event_status: string;
          external_reservation_id: string;
          external_version: number;
          idempotency_key: string;
          outcome: string;
          property_id: string;
          provider: string;
          request_hash: string;
          reservation_id?: string | null;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string | null;
          conflict_id?: string | null;
          created_at?: string;
          event_status?: string;
          external_reservation_id?: string;
          external_version?: number;
          idempotency_key?: string;
          outcome?: string;
          property_id?: string;
          provider?: string;
          request_hash?: string;
          reservation_id?: string | null;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "ota_reservation_events_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      ota_reservation_links: {
        Row: {
          created_at: string;
          external_reservation_id: string;
          external_status: string;
          external_version: number;
          ota_reservation_code: string | null;
          property_id: string;
          provider: string;
          provider_booking_reference: string | null;
          reported_currency: string | null;
          reported_total_minor: number | null;
          reservation_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          external_reservation_id: string;
          external_status: string;
          external_version: number;
          ota_reservation_code?: string | null;
          property_id: string;
          provider: string;
          provider_booking_reference?: string | null;
          reported_currency?: string | null;
          reported_total_minor?: number | null;
          reservation_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          external_reservation_id?: string;
          external_status?: string;
          external_version?: number;
          ota_reservation_code?: string | null;
          property_id?: string;
          provider?: string;
          provider_booking_reference?: string | null;
          reported_currency?: string | null;
          reported_total_minor?: number | null;
          reservation_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ota_reservation_links_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      payment_attempts: {
        Row: {
          account_ref: string;
          amount_minor: number;
          checkout_reference: string | null;
          checkout_url: string | null;
          created_at: string;
          created_by: string;
          currency: string;
          description: string;
          expires_at: string | null;
          folio_id: string;
          id: string;
          idempotency_key: string;
          last_code: string | null;
          mode: string;
          paid_minor: number;
          property_id: string;
          provider: string;
          reservation_id: string;
          revision: number;
          state: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_ref: string;
          amount_minor: number;
          checkout_reference?: string | null;
          checkout_url?: string | null;
          created_at?: string;
          created_by: string;
          currency: string;
          description: string;
          expires_at?: string | null;
          folio_id: string;
          id?: string;
          idempotency_key: string;
          last_code?: string | null;
          mode: string;
          paid_minor?: number;
          property_id: string;
          provider: string;
          reservation_id: string;
          revision?: number;
          state: string;
          updated_at?: string;
        };
        Update: {
          account_ref?: string;
          amount_minor?: number;
          checkout_reference?: string | null;
          checkout_url?: string | null;
          created_at?: string;
          created_by?: string;
          currency?: string;
          description?: string;
          expires_at?: string | null;
          folio_id?: string;
          id?: string;
          idempotency_key?: string;
          last_code?: string | null;
          mode?: string;
          paid_minor?: number;
          property_id?: string;
          provider?: string;
          reservation_id?: string;
          revision?: number;
          state?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_attempts_folio_id_property_id_fkey";
            columns: ["folio_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "folios";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "payment_attempts_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_attempts_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      payment_events: {
        Row: {
          actor_id: string | null;
          amount_minor: number | null;
          attempt_id: string;
          code: string | null;
          currency: string | null;
          event_type: string;
          evidence: string;
          financial_entry_id: string | null;
          id: string;
          occurred_at: string | null;
          outcome: string;
          payment_reference: string | null;
          property_id: string;
          provider: string;
          provider_event_id: string;
          received_at: string;
          refund_id: string | null;
          refund_reference: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          amount_minor?: number | null;
          attempt_id: string;
          code?: string | null;
          currency?: string | null;
          event_type: string;
          evidence: string;
          financial_entry_id?: string | null;
          id?: string;
          occurred_at?: string | null;
          outcome: string;
          payment_reference?: string | null;
          property_id: string;
          provider: string;
          provider_event_id: string;
          received_at?: string;
          refund_id?: string | null;
          refund_reference?: string | null;
        };
        Update: {
          actor_id?: string | null;
          amount_minor?: number | null;
          attempt_id?: string;
          code?: string | null;
          currency?: string | null;
          event_type?: string;
          evidence?: string;
          financial_entry_id?: string | null;
          id?: string;
          occurred_at?: string | null;
          outcome?: string;
          payment_reference?: string | null;
          property_id?: string;
          provider?: string;
          provider_event_id?: string;
          received_at?: string;
          refund_id?: string | null;
          refund_reference?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "payment_events_attempt_id_property_id_fkey";
            columns: ["attempt_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "payment_attempts";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "payment_events_financial_entry_id_fkey";
            columns: ["financial_entry_id"];
            isOneToOne: false;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_events_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_events_refund_id_fkey";
            columns: ["refund_id"];
            isOneToOne: false;
            referencedRelation: "payment_refunds";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_refunds: {
        Row: {
          amount_minor: number;
          attempt_id: string;
          channel_job_id: string | null;
          created_at: string;
          currency: string;
          financial_entry_id: string | null;
          folio_id: string;
          id: string;
          idempotency_key: string;
          last_code: string | null;
          property_id: string;
          provider_refund_reference: string | null;
          reason: string;
          requested_by: string;
          state: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          attempt_id: string;
          channel_job_id?: string | null;
          created_at?: string;
          currency: string;
          financial_entry_id?: string | null;
          folio_id: string;
          id?: string;
          idempotency_key: string;
          last_code?: string | null;
          property_id: string;
          provider_refund_reference?: string | null;
          reason: string;
          requested_by: string;
          state: string;
          updated_at?: string;
        };
        Update: {
          amount_minor?: number;
          attempt_id?: string;
          channel_job_id?: string | null;
          created_at?: string;
          currency?: string;
          financial_entry_id?: string | null;
          folio_id?: string;
          id?: string;
          idempotency_key?: string;
          last_code?: string | null;
          property_id?: string;
          provider_refund_reference?: string | null;
          reason?: string;
          requested_by?: string;
          state?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_refunds_attempt_id_property_id_fkey";
            columns: ["attempt_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "payment_attempts";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "payment_refunds_channel_job_id_fkey";
            columns: ["channel_job_id"];
            isOneToOne: true;
            referencedRelation: "channel_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_refunds_financial_entry_id_fkey";
            columns: ["financial_entry_id"];
            isOneToOne: false;
            referencedRelation: "financial_entries";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_refunds_folio_id_property_id_fkey";
            columns: ["folio_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "folios";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "payment_refunds_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_requests: {
        Row: {
          actor_id: string;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "payment_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_test_checkouts: {
        Row: {
          account_ref: string;
          amount_minor: number;
          created_at: string;
          currency: string;
          description: string;
          expires_at: string;
          payments: NonNullable<Json>;
          reference: string;
          request_key: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          account_ref: string;
          amount_minor: number;
          created_at?: string;
          currency: string;
          description: string;
          expires_at: string;
          payments?: NonNullable<Json>;
          reference: string;
          request_key: string;
          status: string;
        };
        Update: {
          account_ref?: string;
          amount_minor?: number;
          created_at?: string;
          currency?: string;
          description?: string;
          expires_at?: string;
          payments?: NonNullable<Json>;
          reference?: string;
          request_key?: string;
          status?: string;
        };
        Relationships: [];
      };
      payment_test_refunds: {
        Row: {
          amount_minor: number;
          checkout_reference: string;
          created_at: string;
          currency: string;
          reference: string;
          request_key: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          checkout_reference: string;
          created_at?: string;
          currency: string;
          reference: string;
          request_key: string;
          status: string;
        };
        Update: {
          amount_minor?: number;
          checkout_reference?: string;
          created_at?: string;
          currency?: string;
          reference?: string;
          request_key?: string;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_test_refunds_checkout_reference_fkey";
            columns: ["checkout_reference"];
            isOneToOne: false;
            referencedRelation: "payment_test_checkouts";
            referencedColumns: ["reference"];
          },
        ];
      };
      properties: {
        Row: {
          check_in_time: string;
          check_out_time: string;
          created_at: string;
          default_currency: string;
          id: string;
          is_fixture: boolean;
          name: string;
          slug: string;
          timezone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          check_in_time?: string;
          check_out_time?: string;
          created_at?: string;
          default_currency: string;
          id?: string;
          is_fixture?: boolean;
          name: string;
          slug: string;
          timezone: string;
          updated_at?: string;
        };
        Update: {
          check_in_time?: string;
          check_out_time?: string;
          created_at?: string;
          default_currency?: string;
          id?: string;
          is_fixture?: boolean;
          name?: string;
          slug?: string;
          timezone?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      rate_change_requests: {
        Row: {
          actor_id: string;
          changed_nights: string[];
          idempotency_key: string;
          kind: string;
          nights: unknown;
          occurred_at: string;
          patch: NonNullable<Json>;
          property_id: string;
          rate_plan_id: string;
          reason: string;
          request_hash: string;
          revision: number;
          room_type_id: string | null;
          weekdays: number[];
        };
        ComputedFields: never;
        Insert: {
          actor_id: string;
          changed_nights?: string[];
          idempotency_key: string;
          kind: string;
          nights?: unknown;
          occurred_at?: string;
          patch: NonNullable<Json>;
          property_id: string;
          rate_plan_id: string;
          reason: string;
          request_hash: string;
          revision: number;
          room_type_id?: string | null;
          weekdays?: number[];
        };
        Update: {
          actor_id?: string;
          changed_nights?: string[];
          idempotency_key?: string;
          kind?: string;
          nights?: unknown;
          occurred_at?: string;
          patch?: NonNullable<Json>;
          property_id?: string;
          rate_plan_id?: string;
          reason?: string;
          request_hash?: string;
          revision?: number;
          room_type_id?: string | null;
          weekdays?: number[];
        };
        Relationships: [
          {
            foreignKeyName: "rate_change_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "rate_change_requests_rate_plan_id_property_id_fkey";
            columns: ["rate_plan_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rate_plans";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      rate_nights: {
        Row: {
          amount_minor: number | null;
          closed_to_arrival: boolean;
          closed_to_departure: boolean;
          extra_adult_minor: number;
          extra_child_minor: number;
          included_occupancy: number;
          max_occupancy: number | null;
          max_stay: number | null;
          min_stay: number | null;
          night: string;
          property_id: string;
          rate_plan_id: string;
          revision: number;
          room_type_id: string;
          stop_sell: boolean;
        };
        ComputedFields: never;
        Insert: {
          amount_minor?: number | null;
          closed_to_arrival?: boolean;
          closed_to_departure?: boolean;
          extra_adult_minor?: number;
          extra_child_minor?: number;
          included_occupancy?: number;
          max_occupancy?: number | null;
          max_stay?: number | null;
          min_stay?: number | null;
          night: string;
          property_id: string;
          rate_plan_id: string;
          revision: number;
          room_type_id: string;
          stop_sell?: boolean;
        };
        Update: {
          amount_minor?: number | null;
          closed_to_arrival?: boolean;
          closed_to_departure?: boolean;
          extra_adult_minor?: number;
          extra_child_minor?: number;
          included_occupancy?: number;
          max_occupancy?: number | null;
          max_stay?: number | null;
          min_stay?: number | null;
          night?: string;
          property_id?: string;
          rate_plan_id?: string;
          revision?: number;
          room_type_id?: string;
          stop_sell?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "rate_nights_rate_plan_id_property_id_fkey";
            columns: ["rate_plan_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rate_plans";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "rate_nights_room_type_id_property_id_fkey";
            columns: ["room_type_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "room_types";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      rate_plan_charges: {
        Row: {
          amount_minor: number | null;
          basis_points: number | null;
          calculation: Database["public"]["Enums"]["rate_charge_calc"];
          code: string;
          included: boolean;
          kind: Database["public"]["Enums"]["rate_charge_kind"];
          label: string;
          property_id: string;
          rate_plan_id: string;
          sort_order: number;
        };
        ComputedFields: never;
        Insert: {
          amount_minor?: number | null;
          basis_points?: number | null;
          calculation: Database["public"]["Enums"]["rate_charge_calc"];
          code: string;
          included: boolean;
          kind: Database["public"]["Enums"]["rate_charge_kind"];
          label: string;
          property_id: string;
          rate_plan_id: string;
          sort_order?: number;
        };
        Update: {
          amount_minor?: number | null;
          basis_points?: number | null;
          calculation?: Database["public"]["Enums"]["rate_charge_calc"];
          code?: string;
          included?: boolean;
          kind?: Database["public"]["Enums"]["rate_charge_kind"];
          label?: string;
          property_id?: string;
          rate_plan_id?: string;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: "rate_plan_charges_rate_plan_id_property_id_fkey";
            columns: ["rate_plan_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rate_plans";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      rate_plans: {
        Row: {
          active: boolean;
          charges_status: string;
          code: string;
          created_at: string;
          currency: string;
          id: string;
          name: string;
          property_id: string;
          revision: number;
          stay_length_basis: Database["public"]["Enums"]["stay_length_basis"];
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          charges_status?: string;
          code: string;
          created_at?: string;
          currency: string;
          id?: string;
          name: string;
          property_id: string;
          revision?: number;
          stay_length_basis: Database["public"]["Enums"]["stay_length_basis"];
        };
        Update: {
          active?: boolean;
          charges_status?: string;
          code?: string;
          created_at?: string;
          currency?: string;
          id?: string;
          name?: string;
          property_id?: string;
          revision?: number;
          stay_length_basis?: Database["public"]["Enums"]["stay_length_basis"];
        };
        Relationships: [
          {
            foreignKeyName: "rate_plans_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      reservation_guests: {
        Row: {
          created_at: string;
          created_by: string | null;
          guest_id: string;
          id: string;
          property_id: string;
          removed_at: string | null;
          removed_by: string | null;
          reservation_id: string;
          role: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          guest_id: string;
          id?: string;
          property_id: string;
          removed_at?: string | null;
          removed_by?: string | null;
          reservation_id: string;
          role: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          guest_id?: string;
          id?: string;
          property_id?: string;
          removed_at?: string | null;
          removed_by?: string | null;
          reservation_id?: string;
          role?: string;
        };
        Relationships: [
          {
            foreignKeyName: "reservation_guests_guest_id_property_id_fkey";
            columns: ["guest_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "guests";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "reservation_guests_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      reservation_requests: {
        Row: {
          actor_id: string | null;
          created_at: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          created_at?: string;
          idempotency_key: string;
          property_id: string;
          request_hash: string;
          result: NonNullable<Json>;
        };
        Update: {
          actor_id?: string | null;
          created_at?: string;
          idempotency_key?: string;
          property_id?: string;
          request_hash?: string;
          result?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "reservation_requests_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      reservations: {
        Row: {
          code: string;
          created_at: string;
          created_by: string | null;
          currency: string;
          hold_expires_at: string | null;
          id: string;
          idempotency_key: string;
          notes: string | null;
          primary_guest_id: string;
          property_id: string;
          request_hash: string;
          revision: number;
          source: Database["public"]["Enums"]["reservation_source"];
          source_reference: string | null;
          status: Database["public"]["Enums"]["reservation_status"];
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          created_at?: string;
          created_by?: string | null;
          currency: string;
          hold_expires_at?: string | null;
          id?: string;
          idempotency_key: string;
          notes?: string | null;
          primary_guest_id: string;
          property_id: string;
          request_hash: string;
          revision?: number;
          source: Database["public"]["Enums"]["reservation_source"];
          source_reference?: string | null;
          status: Database["public"]["Enums"]["reservation_status"];
          updated_at?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          hold_expires_at?: string | null;
          id?: string;
          idempotency_key?: string;
          notes?: string | null;
          primary_guest_id?: string;
          property_id?: string;
          request_hash?: string;
          revision?: number;
          source?: Database["public"]["Enums"]["reservation_source"];
          source_reference?: string | null;
          status?: Database["public"]["Enums"]["reservation_status"];
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "reservations_primary_guest_id_property_id_fkey";
            columns: ["primary_guest_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "guests";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "reservations_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      role_permissions: {
        Row: {
          permission: string;
          role: Database["public"]["Enums"]["staff_role"];
        };
        ComputedFields: never;
        Insert: {
          permission: string;
          role: Database["public"]["Enums"]["staff_role"];
        };
        Update: {
          permission?: string;
          role?: Database["public"]["Enums"]["staff_role"];
        };
        Relationships: [];
      };
      room_assignments: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          nights: unknown;
          property_id: string;
          released_at: string | null;
          room_id: string | null;
          stay_item_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          nights: unknown;
          property_id: string;
          released_at?: string | null;
          room_id?: string | null;
          stay_item_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          nights?: unknown;
          property_id?: string;
          released_at?: string | null;
          room_id?: string | null;
          stay_item_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "room_assignments_room_id_property_id_fkey";
            columns: ["room_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "room_assignments_stay_item_id_property_id_fkey";
            columns: ["stay_item_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "stay_items";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      room_readiness_records: {
        Row: {
          effective_from: string;
          id: number;
          property_id: string;
          reason: string;
          recorded_at: string;
          recorded_by: string;
          room_id: string;
          state: string;
          task_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          effective_from: string;
          id?: never;
          property_id: string;
          reason: string;
          recorded_at?: string;
          recorded_by: string;
          room_id: string;
          state: string;
          task_id?: string | null;
        };
        Update: {
          effective_from?: string;
          id?: never;
          property_id?: string;
          reason?: string;
          recorded_at?: string;
          recorded_by?: string;
          room_id?: string;
          state?: string;
          task_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "room_readiness_records_room_id_property_id_fkey";
            columns: ["room_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "room_readiness_records_task_id_property_id_fkey";
            columns: ["task_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "operations_tasks";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      room_turnover_needs: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          needed_from: string;
          property_id: string;
          reservation_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          room_id: string;
          stay_item_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          needed_from: string;
          property_id: string;
          reservation_id: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          room_id: string;
          stay_item_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          needed_from?: string;
          property_id?: string;
          reservation_id?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          room_id?: string;
          stay_item_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "room_turnover_needs_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "room_turnover_needs_room_id_property_id_fkey";
            columns: ["room_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "rooms";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "room_turnover_needs_stay_item_id_property_id_fkey";
            columns: ["stay_item_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "stay_items";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      room_types: {
        Row: {
          active: boolean;
          code: string;
          id: string;
          max_occupancy: number;
          name: string;
          property_id: string;
          sort_order: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          id?: string;
          max_occupancy: number;
          name: string;
          property_id: string;
          sort_order?: number;
        };
        Update: {
          active?: boolean;
          code?: string;
          id?: string;
          max_occupancy?: number;
          name?: string;
          property_id?: string;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: "room_types_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
      rooms: {
        Row: {
          active: boolean;
          code: string;
          id: string;
          name: string;
          property_id: string;
          room_type_id: string;
          sort_order: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          id?: string;
          name: string;
          property_id: string;
          room_type_id: string;
          sort_order?: number;
        };
        Update: {
          active?: boolean;
          code?: string;
          id?: string;
          name?: string;
          property_id?: string;
          room_type_id?: string;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: "rooms_room_type_id_property_id_fkey";
            columns: ["room_type_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "room_types";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      stay_events: {
        Row: {
          action: string;
          actor_id: string;
          decisions: NonNullable<Json>;
          id: number;
          local_date: string;
          occurred_at: string;
          property_id: string;
          reason: string | null;
          reservation_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id: string;
          decisions?: NonNullable<Json>;
          id?: never;
          local_date: string;
          occurred_at?: string;
          property_id: string;
          reason?: string | null;
          reservation_id: string;
        };
        Update: {
          action?: string;
          actor_id?: string;
          decisions?: NonNullable<Json>;
          id?: never;
          local_date?: string;
          occurred_at?: string;
          property_id?: string;
          reason?: string | null;
          reservation_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "stay_events_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      stay_items: {
        Row: {
          adults: number;
          arrival: string;
          children: number;
          created_at: string;
          departure: string;
          id: string;
          nights: unknown;
          property_id: string;
          removed_at: string | null;
          reservation_id: string;
          room_type_id: string;
        };
        ComputedFields: never;
        Insert: {
          adults: number;
          arrival: string;
          children?: number;
          created_at?: string;
          departure: string;
          id?: string;
          nights?: never;
          property_id: string;
          removed_at?: string | null;
          reservation_id: string;
          room_type_id: string;
        };
        Update: {
          adults?: number;
          arrival?: string;
          children?: number;
          created_at?: string;
          departure?: string;
          id?: string;
          nights?: never;
          property_id?: string;
          removed_at?: string | null;
          reservation_id?: string;
          room_type_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "stay_items_reservation_id_property_id_fkey";
            columns: ["reservation_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id", "property_id"];
          },
          {
            foreignKeyName: "stay_items_room_type_id_property_id_fkey";
            columns: ["room_type_id", "property_id"];
            isOneToOne: false;
            referencedRelation: "room_types";
            referencedColumns: ["id", "property_id"];
          },
        ];
      };
      stay_price_snapshots: {
        Row: {
          accepted_at: string;
          accepted_by: string | null;
          currency: string;
          id: string;
          property_id: string;
          rate_plan_id: string;
          rate_plan_revision: number;
          reservation_id: string;
          reservation_revision: number;
          snapshot: NonNullable<Json>;
          stay_item_id: string;
          total_minor: number;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string;
          accepted_by?: string | null;
          currency: string;
          id?: string;
          property_id: string;
          rate_plan_id: string;
          rate_plan_revision: number;
          reservation_id: string;
          reservation_revision: number;
          snapshot: NonNullable<Json>;
          stay_item_id: string;
          total_minor: number;
        };
        Update: {
          accepted_at?: string;
          accepted_by?: string | null;
          currency?: string;
          id?: string;
          property_id?: string;
          rate_plan_id?: string;
          rate_plan_revision?: number;
          reservation_id?: string;
          reservation_revision?: number;
          snapshot?: NonNullable<Json>;
          stay_item_id?: string;
          total_minor?: number;
        };
        Relationships: [
          {
            foreignKeyName: "stay_price_snapshots_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stay_price_snapshots_reservation_id_fkey";
            columns: ["reservation_id"];
            isOneToOne: false;
            referencedRelation: "reservations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "stay_price_snapshots_stay_item_id_fkey";
            columns: ["stay_item_id"];
            isOneToOne: false;
            referencedRelation: "stay_items";
            referencedColumns: ["id"];
          },
        ];
      };
      whatsapp_templates: {
        Row: {
          body_preview: string;
          created_at: string;
          created_by: string | null;
          id: string;
          language_code: string;
          name: string;
          param_count: number;
          property_id: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body_preview: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          language_code: string;
          name: string;
          param_count?: number;
          property_id: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          body_preview?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          language_code?: string;
          name?: string;
          param_count?: number;
          property_id?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "whatsapp_templates_property_id_fkey";
            columns: ["property_id"];
            isOneToOne: false;
            referencedRelation: "properties";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      aiosell_configure: {
        Args: { p_enabled: boolean; p_property_id: string; p_reason: string };
        Returns: Json;
      };
      aiosell_delivery_context: { Args: { p_job_id: string }; Returns: Json };
      aiosell_fixture_property: { Args: Record<PropertyKey, never>; Returns: string };
      aiosell_ingest: {
        Args: { p_event: Json; p_key: string; p_property_id: string };
        Returns: Json;
      };
      aiosell_open_conflicts: { Args: { p_property_id: string }; Returns: Json };
      aiosell_prepare: { Args: Record<PropertyKey, never>; Returns: Json };
      aiosell_status: { Args: { p_property_id: string }; Returns: Json };
      change_rates: {
        Args: {
          p_expected_revision: number;
          p_from: string;
          p_idempotency_key: string;
          p_patch: Json;
          p_property_id: string;
          p_rate_plan_id: string;
          p_reason: string;
          p_room_type_id: string;
          p_to: string;
          p_weekdays: number[];
        };
        Returns: Json;
      };
      channel_claim: {
        Args: { p_lease_ms: number; p_limit: number; p_worker: string };
        Returns: Json[];
      };
      channel_extend_lease: {
        Args: { p_id: string; p_lease_ms: number; p_token: string };
        Returns: string;
      };
      channel_finish: {
        Args: { p_id: string; p_token: string; p_transition: Json };
        Returns: Json;
      };
      channel_operator_retry: {
        Args: { p_extra: number; p_job_id: string; p_property_id: string; p_reason: string };
        Returns: Json;
      };
      channel_reconcile: {
        Args: { p_job_id: string; p_property_id: string; p_reason: string; p_resolution: string };
        Returns: Json;
      };
      channel_resume_parked: {
        Args: {
          p_account_ref: string;
          p_property_id: string;
          p_provider: string;
          p_reason: string;
        };
        Returns: number;
      };
      channel_start_dispatch: { Args: { p_id: string; p_token: string }; Returns: Json };
      channel_switch_change: {
        Args: {
          p_action: string;
          p_booking_id?: string;
          p_property_id: string;
          p_provider: string;
          p_reason: string;
          p_reservation_id?: string;
          p_token?: string;
        };
        Returns: Json;
      };
      channel_switch_status: {
        Args: { p_preview?: boolean; p_property_id: string; p_provider: string };
        Returns: Json;
      };
      cloudbeds_apply_sync: {
        Args: {
          p_cursor: string;
          p_property_id: string;
          p_requests: number;
          p_rows: Json;
          p_token: string;
        };
        Returns: Json;
      };
      cloudbeds_claim_sync: { Args: { p_property_id: string; p_token: string }; Returns: boolean };
      cloudbeds_record_sync_failure: {
        Args: { p_error_code: string; p_property_id: string; p_requests: number };
        Returns: undefined;
      };
      cloudbeds_release_sync: {
        Args: { p_property_id: string; p_token: string };
        Returns: undefined;
      };
      complete_assistant_quota: {
        Args: {
          p_flags: Json;
          p_kind: string;
          p_model: string;
          p_outcome: string;
          p_property_id: string;
          p_provider: string;
          p_reference_ids: Json;
          p_reservation_id: string;
          p_subject_id?: string;
          p_suggestion_length?: number;
          p_suggestion_sha256?: string;
          p_usage: Json;
        };
        Returns: string;
      };
      configure_rate_plan: {
        Args: {
          p_expected_revision: number;
          p_idempotency_key: string;
          p_plan: Json;
          p_property_id: string;
          p_rate_plan_id: string;
          p_reason: string;
        };
        Returns: Json;
      };
      confirm_direct_booking: {
        Args: { p_property_id: string; p_reservation_id: string; p_revision: number };
        Returns: undefined;
      };
      create_guest: {
        Args: { p_guest: Json; p_idempotency_key: string; p_property_id: string };
        Returns: Json;
      };
      create_reservation: {
        Args: {
          p_guest: Json;
          p_idempotency_key: string;
          p_items: Json;
          p_notes?: string;
          p_property_id: string;
          p_source?: Database["public"]["Enums"]["reservation_source"];
        };
        Returns: Json;
      };
      create_reservation_hold: {
        Args: {
          p_expires_at: string;
          p_guest: Json;
          p_idempotency_key: string;
          p_items: Json;
          p_notes?: string;
          p_property_id: string;
          p_source?: Database["public"]["Enums"]["reservation_source"];
        };
        Returns: Json;
      };
      experiences_configure: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      experiences_mutate: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      finance_get_folio: { Args: { p_folio_id: string; p_property_id: string }; Returns: Json };
      finance_mutate: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      finance_reconcile_import: {
        Args: {
          p_confirm_reported_balance: boolean;
          p_currency: string;
          p_idempotency_key: string;
          p_opening_amount_minor: string;
          p_property_id: string;
          p_reason: string;
          p_summary_id: string;
        };
        Returns: Json;
      };
      finance_reservation_summary: {
        Args: { p_property_id: string; p_reservation_id: string };
        Returns: Json;
      };
      first_run_available: { Args: Record<PropertyKey, never>; Returns: boolean };
      import_apply_batch: {
        Args: { p_batch: Json; p_idempotency_key: string; p_property_id: string };
        Returns: Json;
      };
      import_data_freshness: { Args: { p_property_id: string }; Returns: Json };
      import_upload: {
        Args: {
          p_action: string;
          p_hex?: string;
          p_name?: string;
          p_property_id: string;
          p_token?: string;
        };
        Returns: Json;
      };
      list_operations_staff: { Args: { p_property_id: string }; Returns: Json };
      list_recent_direct_bookings: { Args: { p_property_id: string }; Returns: Json };
      messaging_mutate: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      messaging_send_whatsapp: {
        Args: { p_idempotency_key: string; p_payload: Json; p_property_id: string };
        Returns: Json;
      };
      mutate_reservation: {
        Args: {
          p_action: string;
          p_expected_revision: number;
          p_idempotency_key: string;
          p_payload?: Json;
          p_property_id: string;
          p_reason: string;
          p_reservation_id: string;
        };
        Returns: Json;
      };
      nestiz_calendar_get: {
        Args: { p_external_room_id: string; p_from: string; p_property_id: string; p_to: string };
        Returns: Json;
      };
      nestiz_calendar_record: {
        Args: { p_external_room_id: string; p_nights: Json; p_property_id: string };
        Returns: number;
      };
      nestiz_full_resync: { Args: { p_property_id: string }; Returns: undefined };
      nestiz_linked_bookings: { Args: { p_property_id: string }; Returns: Json };
      nestiz_mirror_lookup: {
        Args: { p_property_id: string; p_source_id: string; p_source_kind: string };
        Returns: Json;
      };
      nestiz_mirror_plan: { Args: { p_property_id?: string }; Returns: Json };
      nestiz_mirror_record: {
        Args: {
          p_action: string;
          p_nestiz_booking_id: string;
          p_property_id: string;
          p_result: string;
          p_source_id: string;
          p_source_kind: string;
        };
        Returns: undefined;
      };
      nestiz_open_conflicts: { Args: { p_property_id: string }; Returns: Json };
      nestiz_prepare_cutover: {
        Args: {
          p_account_ref: string;
          p_actor: string;
          p_expected?: string;
          p_listings: string[];
          p_property_id: string;
          p_remote: Json;
        };
        Returns: Json;
      };
      nestiz_resolve_conflict: {
        Args: { p_conflict_id: string; p_property_id: string; p_reason: string };
        Returns: Json;
      };
      nestiz_status: { Args: { p_property_id: string }; Returns: Json };
      nestiz_sync_get: { Args: { p_account_ref: string; p_property_id: string }; Returns: Json };
      nestiz_sync_save: {
        Args: { p_account_ref: string; p_patch: Json; p_property_id: string };
        Returns: undefined;
      };
      online_worker_status: { Args: { p_property_id: string }; Returns: Json };
      operations_mutate: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      ota_account_configure: {
        Args: {
          p_access_state: string;
          p_account_ref: string;
          p_ari_window_days: number;
          p_enabled: boolean;
          p_property_id: string;
          p_provider: string;
          p_reason: string;
        };
        Returns: Json;
      };
      ota_ari_plan: { Args: { p_property_id?: string }; Returns: Json };
      ota_ari_request_full_sync: {
        Args: { p_property_id: string; p_provider: string; p_reason: string };
        Returns: Json;
      };
      ota_conflict_resolve: {
        Args: { p_action: string; p_conflict_id: string; p_property_id: string; p_reason: string };
        Returns: Json;
      };
      ota_ingest_message: {
        Args: {
          p_account_ref: string;
          p_idempotency_key: string;
          p_message: Json;
          p_property_id: string;
          p_provider: string;
        };
        Returns: Json;
      };
      ota_ingest_reservation: {
        Args: {
          p_account_ref: string;
          p_event: Json;
          p_idempotency_key: string;
          p_property_id: string;
          p_provider: string;
        };
        Returns: Json;
      };
      ota_mapping_remove: {
        Args: { p_mapping_id: string; p_property_id: string; p_reason: string };
        Returns: Json;
      };
      ota_mapping_set: {
        Args: {
          p_external_rate_id: string;
          p_external_room_id: string;
          p_property_id: string;
          p_provider: string;
          p_rate_plan_id: string;
          p_reason: string;
          p_room_type_id: string;
        };
        Returns: Json;
      };
      ota_message_send: {
        Args: {
          p_draft_id: string;
          p_expected_revision: number;
          p_idempotency_key: string;
          p_property_id: string;
        };
        Returns: Json;
      };
      ota_record_pull: {
        Args: { p_code: string; p_ok: boolean; p_property_id: string; p_provider: string };
        Returns: undefined;
      };
      payments_mutate: {
        Args: {
          p_action: string;
          p_idempotency_key: string;
          p_payload: Json;
          p_property_id: string;
        };
        Returns: Json;
      };
      property_configure: {
        Args: { p_action: string; p_payload: Json; p_property_id: string };
        Returns: Json;
      };
      property_create: { Args: { p_payload: Json }; Returns: Json };
      property_staff: { Args: { p_property_id: string }; Returns: Json };
      property_staff_mutate: {
        Args: { p_action: string; p_payload: Json; p_property_id: string };
        Returns: Json;
      };
      queue_email_test: {
        Args: {
          p_account_ref: string;
          p_mode: string;
          p_property_id: string;
          p_recipient: string;
          p_request_id: string;
        };
        Returns: string;
      };
      read_direct_booking_settings: { Args: { p_property_id: string }; Returns: Json };
      read_inventory_source: { Args: { p_property_id: string }; Returns: Json };
      read_report_facts: {
        Args: { p_from: string; p_on: string; p_property_id: string; p_to: string };
        Returns: Json;
      };
      read_reservation_calendar: {
        Args: { p_from: string; p_property_id: string; p_to: string };
        Returns: Json;
      };
      read_room_readiness: { Args: { p_night: string; p_property_id: string }; Returns: Json };
      read_stay_status: {
        Args: { p_property_id: string; p_reservation_id: string };
        Returns: Json;
      };
      read_unanswered_threads: {
        Args: { p_channel?: string; p_limit?: number; p_offset?: number; p_property_id: string };
        Returns: Json;
      };
      record_assistant_suggestion: {
        Args: {
          p_flags: Json;
          p_kind: string;
          p_model: string;
          p_outcome: string;
          p_property_id: string;
          p_provider: string;
          p_reference_ids: Json;
          p_subject_id?: string;
          p_suggestion_length?: number;
          p_suggestion_sha256?: string;
          p_usage: Json;
        };
        Returns: string;
      };
      record_room_readiness: {
        Args: {
          p_idempotency_key: string;
          p_property_id: string;
          p_reason: string;
          p_room_id: string;
          p_state: string;
          p_task_id?: string;
        };
        Returns: Json;
      };
      release_expired_holds: { Args: { p_limit?: number; p_property_id: string }; Returns: Json };
      reserve_assistant_quota: {
        Args: {
          p_kind: string;
          p_model: string;
          p_property_id: string;
          p_provider: string;
          p_subject_id?: string;
        };
        Returns: string;
      };
      save_direct_booking_settings: {
        Args: {
          p_acknowledge: boolean;
          p_booking_status: string;
          p_enabled: boolean;
          p_max_nights: number;
          p_max_rooms: number;
          p_policies: Json;
          p_property_id: string;
          p_rate_plan_id: string;
          p_revision: number;
          p_rooms: Json;
        };
        Returns: undefined;
      };
      search_guests: {
        Args: { p_limit?: number; p_property_id: string; p_query: string };
        Returns: Json;
      };
      search_reservations: {
        Args: {
          p_from?: string;
          p_limit?: number;
          p_property_id: string;
          p_query: string;
          p_status?: Database["public"]["Enums"]["reservation_status"];
          p_to?: string;
        };
        Returns: Json;
      };
      set_inventory_block: {
        Args: {
          p_arrival?: string;
          p_block_id?: string;
          p_blocked: boolean;
          p_departure?: string;
          p_idempotency_key: string;
          p_property_id: string;
          p_reason: string;
          p_room_id?: string;
        };
        Returns: Json;
      };
      set_inventory_source: {
        Args: {
          p_expected_revision: number;
          p_mode: string;
          p_property_id: string;
          p_reason: string;
          p_reconciled: boolean;
        };
        Returns: Json;
      };
      set_reservation_guest: {
        Args: {
          p_expected_revision: number;
          p_guest_id: string;
          p_idempotency_key: string;
          p_linked: boolean;
          p_property_id: string;
          p_reason: string;
          p_reservation_id: string;
        };
        Returns: Json;
      };
      transition_stay: {
        Args: {
          p_action: string;
          p_decisions?: Json;
          p_expected_revision: number;
          p_idempotency_key: string;
          p_property_id: string;
          p_reason?: string;
          p_reservation_id: string;
        };
        Returns: Json;
      };
      update_guest: {
        Args: {
          p_expected_revision: number;
          p_guest: Json;
          p_guest_id: string;
          p_idempotency_key: string;
          p_property_id: string;
          p_reason: string;
        };
        Returns: Json;
      };
      whatsapp_template_register: {
        Args: {
          p_body_preview: string;
          p_language_code: string;
          p_name: string;
          p_param_count: number;
          p_property_id: string;
          p_status: string;
        };
        Returns: Json;
      };
    };
    Enums: {
      financial_entry_kind: "charge" | "tax" | "payment" | "refund" | "adjustment" | "reversal";
      rate_charge_calc:
        "percent_of_room" | "fixed_per_night" | "fixed_per_person_night" | "fixed_per_stay";
      rate_charge_kind: "tax" | "fee";
      reservation_source:
        | "direct"
        | "phone"
        | "email"
        | "walk_in"
        | "booking_com"
        | "expedia"
        | "import"
        | "other"
        | "direct_web";
      reservation_status:
        "pending" | "confirmed" | "in_house" | "checked_out" | "cancelled" | "no_show";
      staff_role: "owner" | "reception";
      stay_length_basis: "arrival_night" | "every_night";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      financial_entry_kind: ["charge", "tax", "payment", "refund", "adjustment", "reversal"],
      rate_charge_calc: [
        "percent_of_room",
        "fixed_per_night",
        "fixed_per_person_night",
        "fixed_per_stay",
      ],
      rate_charge_kind: ["tax", "fee"],
      reservation_source: [
        "direct",
        "phone",
        "email",
        "walk_in",
        "booking_com",
        "expedia",
        "import",
        "other",
        "direct_web",
      ],
      reservation_status: [
        "pending",
        "confirmed",
        "in_house",
        "checked_out",
        "cancelled",
        "no_show",
      ],
      staff_role: ["owner", "reception"],
      stay_length_basis: ["arrival_night", "every_night"],
    },
  },
} as const;
