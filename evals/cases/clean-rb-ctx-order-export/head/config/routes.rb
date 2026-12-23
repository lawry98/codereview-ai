Rails.application.routes.draw do
  namespace :admin do
    resources :orders, only: :index do
      get :export, on: :collection
    end
  end

  get "up" => "rails/health#show", as: :rails_health_check
end
